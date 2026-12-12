// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Markdown } from "@/components/ui/Markdown";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { StatTile } from "@/components/ui/StatTile";
import { Tabs } from "@/components/ui/Tabs";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import {
  communicationsApi,
  errorMessage,
  fundsApi,
  isApiError,
  offeringsApi,
  type Audience,
  type Communication,
  type CommunicationInput,
  type CommunicationRecipient,
  type ContactStatus,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

const STATUSES: Array<{ value: ContactStatus; label: string }> = [
  { value: "investor", label: "Investors" },
  { value: "prospect", label: "Prospects" },
  { value: "lead", label: "Leads" },
  { value: "inactive", label: "Inactive" },
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function splitList(v: string): string[] {
  return v
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** `<input type="datetime-local">` value (local time) -> ISO 8601 instant. */
function localToIso(v: string): string | null {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function CheckboxGroup<T extends string>({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: Array<{ value: T; label: string }>;
  value: T[];
  onChange: (v: T[]) => void;
}) {
  if (!options.length) return null;
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-6">
        {options.map((o) => (
          <Checkbox
            key={o.value}
            label={o.label}
            checked={value.includes(o.value)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))
            }
          />
        ))}
      </div>
    </fieldset>
  );
}

function Composer({ existing }: { existing: Communication | null }) {
  const router = useRouter();
  const toast = useToast();
  const funds = useQuery((s) => fundsApi.list(s), []);
  const offerings = useQuery((s) => offeringsApi.list(s), []);
  const [id, setId] = useState(existing?.id ?? null);
  const [subject, setSubject] = useState(existing?.subject ?? "");
  const [body, setBody] = useState(existing?.bodyMarkdown ?? "");
  const [audience, setAudience] = useState<Audience>(existing?.audience ?? { statuses: ["investor"] });
  const [tags, setTags] = useState((existing?.audience.tags ?? []).join(", "));
  const [isMarketing, setIsMarketing] = useState(existing?.isMarketing ?? false);
  const [cc, setCc] = useState((existing?.cc ?? []).join(", "));
  const [bcc, setBcc] = useState((existing?.bcc ?? []).join(", "));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ count: number; sample: string[] } | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [scheduleAt, setScheduleAt] = useState("");
  const [scheduleError, setScheduleError] = useState<string>();

  const build = (): CommunicationInput | null => {
    const e: Record<string, string> = {};
    if (!subject.trim()) e.subject = "Enter a subject.";
    if (!body.trim()) e.body = "Write the update.";
    const ccList = splitList(cc);
    const bccList = splitList(bcc);
    if (ccList.some((x) => !EMAIL.test(x))) e.cc = "Check the email addresses.";
    if (bccList.some((x) => !EMAIL.test(x))) e.bcc = "Check the email addresses.";
    if (ccList.length > 20) e.cc = "Use 20 addresses or fewer.";
    if (bccList.length > 20) e.bcc = "Use 20 addresses or fewer.";
    const tagList = splitList(tags);
    const aud: Audience = { ...audience, tags: tagList };
    if (!aud.funds?.length && !aud.offerings?.length && !tagList.length && !aud.statuses?.length)
      e.audience = "Choose at least one audience filter.";
    setErrors(e);
    if (Object.keys(e).length) {
      setFormError("Please fix the highlighted fields.");
      return null;
    }
    setFormError(null);
    return {
      subject: subject.trim(),
      bodyMarkdown: body,
      audience: aud,
      isMarketing,
      cc: ccList,
      bcc: bccList,
    };
  };

  /** Create or update the draft; returns its id. */
  const save = async (): Promise<string | null> => {
    const input = build();
    if (!input) return null;
    setSaving(true);
    try {
      if (id) {
        await communicationsApi.update(id, input);
        return id;
      }
      const { communication } = await communicationsApi.create(input);
      setId(communication.id);
      window.history.replaceState(null, "", `/app/updates/${communication.id}`);
      return communication.id;
    } catch (err) {
      if (!(isApiError(err) && err.redirecting)) setFormError(errorMessage(err));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (await save()) toast.show({ title: "Draft saved", tone: "success" });
  };

  const onPreview = async () => {
    const saved = await save();
    if (!saved) return;
    try {
      setPreview(await communicationsApi.previewAudience(saved));
    } catch (err) {
      if (!(isApiError(err) && err.redirecting)) setFormError(errorMessage(err));
    }
  };

  const onSendClick = async () => {
    const saved = await save();
    if (!saved) return;
    try {
      setPreview(await communicationsApi.previewAudience(saved));
    } catch {
      /* the send dialog still works without a count */
    }
    setSendOpen(true);
  };

  const set = (patch: Partial<Audience>) => {
    setAudience({ ...audience, ...patch });
    setPreview(null);
  };

  return (
    <form onSubmit={onSave} noValidate className="flex flex-col gap-5">
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <Card>
        <div className="flex flex-col gap-4">
          <Input
            label="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            error={errors.subject}
            maxLength={200}
          />
          <Tabs
            label="Message"
            tabs={[
              {
                id: "write",
                label: "Write",
                content: (
                  <Textarea
                    label="Message"
                    hint="Formatting: # heading, **bold**, *italic*, - lists, [link](https://…). HTML isn't supported."
                    rows={14}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    error={errors.body}
                    maxLength={50_000}
                    className="font-mono"
                  />
                ),
              },
              {
                id: "preview",
                label: "Preview",
                content: body.trim() ? (
                  <div className="rounded-lg border border-border p-4">
                    <Markdown source={body} headingOffset={2} />
                  </div>
                ) : (
                  <p className="text-fg-muted">Nothing to preview yet.</p>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Card title="Audience" description="Contacts who match any of the selected filters receive the update.">
        <div className="flex flex-col gap-4">
          {errors.audience ? <p className="text-sm font-medium text-danger">{errors.audience}</p> : null}
          <CheckboxGroup
            legend="Contact status"
            options={STATUSES}
            value={audience.statuses ?? []}
            onChange={(statuses) => set({ statuses })}
          />
          <CheckboxGroup
            legend="Investors in funds"
            options={(funds.data?.items ?? []).map((f) => ({ value: f.id, label: f.name }))}
            value={audience.funds ?? []}
            onChange={(f) => set({ funds: f })}
          />
          <CheckboxGroup
            legend="Interested in offerings"
            options={(offerings.data?.items ?? []).map((o) => ({ value: o.id, label: o.name }))}
            value={audience.offerings ?? []}
            onChange={(o) => set({ offerings: o })}
          />
          <Input
            label="Tags"
            optional
            hint="Separate tags with commas."
            value={tags}
            onChange={(e) => (setTags(e.target.value), setPreview(null))}
          />
          <Checkbox
            label="This is a marketing message"
            checked={isMarketing}
            onChange={(e) => setIsMarketing(e.target.checked)}
            hint="Marketing messages skip contacts who have unsubscribed and include an unsubscribe link."
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Input
              label="Cc"
              optional
              hint="Comma-separated email addresses."
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              error={errors.cc}
              inputMode="email"
              autoComplete="off"
            />
            <Input
              label="Bcc"
              optional
              hint="Comma-separated email addresses."
              value={bcc}
              onChange={(e) => setBcc(e.target.value)}
              error={errors.bcc}
              inputMode="email"
              autoComplete="off"
            />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button variant="secondary" onClick={onPreview} disabled={saving}>
              Preview recipients
            </Button>
            {preview ? (
              <p role="status" className="text-sm">
                <span className="font-semibold">{preview.count.toLocaleString("en-US")}</span> recipients
                {preview.sample.length ? (
                  <span className="text-fg-muted">, including {preview.sample.slice(0, 5).join(", ")}</span>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>
      </Card>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="submit" variant="secondary" loading={saving} loadingLabel="Saving">
          Save draft
        </Button>
        <Button onClick={onSendClick} disabled={saving}>
          Send or schedule
        </Button>
      </div>

      <ConfirmDialog
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        title="Send update"
        description={
          preview
            ? `${preview.count.toLocaleString("en-US")} contacts will receive "${subject}".`
            : `Send "${subject}" to the selected audience.`
        }
        confirmLabel={when === "now" ? "Send now" : "Schedule"}
        validate={() => {
          if (when === "now") return true;
          const iso = localToIso(scheduleAt);
          const err = !iso
            ? "Choose a date and time."
            : new Date(iso).getTime() < Date.now()
              ? "Choose a time in the future."
              : new Date(iso).getTime() > Date.now() + 90 * 86_400_000
                ? "Schedule within 90 days."
                : undefined;
          setScheduleError(err);
          return !err;
        }}
        onConfirm={async () => {
          const r = await communicationsApi.send(id!, when === "later" ? localToIso(scheduleAt)! : undefined);
          toast.show({
            title: when === "now" ? "Update sent" : "Update scheduled",
            description:
              when === "now"
                ? `${r.recipients} recipients.`
                : `${r.recipients} recipients on ${formatDateTime(r.scheduledFor)}.`,
            tone: "success",
          });
          router.push(`/app/updates`);
        }}
      >
        <fieldset>
          <legend className="mb-1 text-sm font-medium">When</legend>
          {(["now", "later"] as const).map((w) => (
            <label key={w} className="flex min-h-tap cursor-pointer items-center gap-3">
              <input
                type="radio"
                name="when"
                value={w}
                checked={when === w}
                onChange={() => setWhen(w)}
                className="size-5 accent-[var(--os-brand)]"
              />
              {w === "now" ? "Send now" : "Schedule for later"}
            </label>
          ))}
        </fieldset>
        {when === "later" ? (
          <Input
            label="Send at (your local time)"
            type="datetime-local"
            value={scheduleAt}
            onChange={(e) => setScheduleAt(e.target.value)}
            error={scheduleError}
          />
        ) : null}
      </ConfirmDialog>
    </form>
  );
}

const recipientColumns: Column<CommunicationRecipient>[] = [
  {
    id: "name",
    header: "Recipient",
    primary: true,
    cell: (r) => `${r.first_name} ${r.last_name}`.trim() || r.email,
  },
  { id: "email", header: "Email", cell: (r) => r.email, hideOnMobile: true },
  {
    id: "delivered",
    header: "Delivered",
    cell: (r) => (r.delivered_at ? formatDateTime(r.delivered_at) : "—"),
  },
  { id: "opened", header: "Opens", numeric: true, cell: (r) => r.open_count },
  { id: "clicked", header: "Clicks", numeric: true, cell: (r) => r.click_count, hideOnMobile: true },
];

function SentView({
  c,
  recipients,
  onCancelled,
}: {
  c: Communication;
  recipients: CommunicationRecipient[];
  onCancelled: () => void;
}) {
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);
  const total = c.stats?.recipients ?? recipients.length;
  const opened = c.stats?.opened ?? recipients.filter((r) => r.opened_at).length;
  const clicked = c.stats?.clicked ?? recipients.filter((r) => r.clicked_at).length;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{c.subject}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-fg-muted">
            <StatusFor status={c.status} />
            {c.status === "scheduled" ? <span>Sends {formatDateTime(c.scheduledFor)}</span> : null}
            {c.status === "sent" ? <span>Sent {formatDateTime(c.sentAt ?? c.scheduledFor)}</span> : null}
          </p>
        </div>
        {c.status === "scheduled" ? (
          <Button variant="secondary" onClick={() => setCancelling(true)}>
            Cancel scheduled send
          </Button>
        ) : null}
      </div>
      {c.status === "sent" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatTile label="Recipients" value={total.toLocaleString("en-US")} />
          <StatTile
            label="Opened"
            value={opened.toLocaleString("en-US")}
            sublabel={total ? `${Math.round((opened / total) * 100)}% of recipients` : undefined}
          />
          <StatTile
            label="Clicked"
            value={clicked.toLocaleString("en-US")}
            sublabel={total ? `${Math.round((clicked / total) * 100)}% of recipients` : undefined}
          />
        </div>
      ) : null}
      <Card title="Message">
        <Markdown source={c.bodyMarkdown} headingOffset={2} />
      </Card>
      {recipients.length ? (
        <ResponsiveTable
          caption="Recipients"
          captionVisible
          columns={recipientColumns}
          rows={recipients}
          rowKey={(r) => r.contact_id}
        />
      ) : null}
      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        title="Cancel scheduled send"
        description="No emails will be sent. You can't reschedule a cancelled update; create a new one instead."
        confirmLabel="Cancel send"
        variant="danger"
        onConfirm={async () => {
          await communicationsApi.cancel(c.id);
          toast.show({ title: "Scheduled send cancelled", tone: "success" });
          onCancelled();
        }}
      />
    </div>
  );
}

export function NewUpdate() {
  return <Composer existing={null} />;
}

export function UpdateDetail({ id }: { id: string }) {
  const q = useQuery((s) => communicationsApi.get(id, s), [id]);
  return (
    <QueryView query={q} what="This update">
      {({ communication, recipients }) =>
        communication.status === "draft" ? (
          <>
            <h1 className="mb-4 text-2xl font-semibold tracking-tight">Edit update</h1>
            <Composer existing={communication} />
          </>
        ) : (
          <SentView c={communication} recipients={recipients} onCancelled={q.reload} />
        )
      }
    </QueryView>
  );
}
