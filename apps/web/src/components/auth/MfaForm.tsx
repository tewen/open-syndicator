// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Icon } from "@/components/shell/icons";
import { authApi, errorMessage, isApiError } from "@/lib/api";
import { goToDestination } from "@/lib/auth-flow";
import { describeWebAuthnError, getPasskeyAssertion, isWebAuthnSupported } from "@/lib/webauthn";
import { FormAlert } from "./FormAlert";

export function MfaForm() {
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"code" | "passkey" | null>(null);
  const [passkeys, setPasskeys] = useState(false);

  useEffect(() => setPasskeys(isWebAuthnSupported()), []);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const digits = code.replace(/\s/g, "");
    if (!/^\d{6}$/.test(digits)) {
      setCodeError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setCodeError(undefined);
    setError(null);
    setBusy("code");
    try {
      await authApi.verifyTotp({ code: digits });
      await goToDestination();
    } catch (err) {
      setBusy(null);
      if (isApiError(err) && err.status === 401) window.location.assign("/login");
      else
        setError(
          isApiError(err) && err.status === 400
            ? "That code is not valid. Check your app and try again."
            : errorMessage(err),
        );
    }
  };

  const usePasskey = async () => {
    setError(null);
    setBusy("passkey");
    try {
      const options = await authApi.passkeyLoginOptions();
      const response = await getPasskeyAssertion(options);
      await authApi.passkeyLoginVerify({ response });
      await goToDestination();
    } catch (err) {
      setBusy(null);
      setError(isApiError(err) ? errorMessage(err) : describeWebAuthnError(err));
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {error ? <FormAlert>{error}</FormAlert> : null}
      {passkeys ? (
        <>
          <Button
            variant="secondary"
            size="lg"
            block
            loading={busy === "passkey"}
            disabled={busy === "code"}
            onClick={usePasskey}
            icon={<Icon name="key" />}
          >
            Use a passkey
          </Button>
          <div className="flex items-center gap-3 text-sm text-fg-muted" role="separator" aria-label="or">
            <span className="h-px flex-1 bg-border" />
            <span aria-hidden="true">or</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Input
          label="Authenticator code"
          hint="Open your authenticator app and enter the 6-digit code for Open Syndicator."
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          maxLength={7}
          className="[&_input]:num [&_input]:tracking-[0.3em]"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          error={codeError}
        />
        <Button
          type="submit"
          size="lg"
          block
          loading={busy === "code"}
          disabled={busy === "passkey"}
          loadingLabel="Verifying"
        >
          Verify
        </Button>
      </form>
    </div>
  );
}
