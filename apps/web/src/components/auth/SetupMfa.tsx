// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { QrCode } from "@/components/ui/QrCode";
import { Icon } from "@/components/shell/icons";
import { authApi, errorMessage, isApiError, type TotpSetupResponse } from "@/lib/api";
import { goToDestination } from "@/lib/auth-flow";
import { createPasskey, describeWebAuthnError, isWebAuthnSupported } from "@/lib/webauthn";
import { FormAlert } from "./FormAlert";

function groupSecret(secret: string): string {
  return secret
    .replace(/\s/g, "")
    .replace(/(.{4})/g, "$1 ")
    .trim();
}

export function SetupMfa() {
  const [passkeysSupported, setPasskeysSupported] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);

  const [totp, setTotp] = useState<TotpSetupResponse | null>(null);
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | undefined>();
  const [enabling, setEnabling] = useState(false);

  const [done, setDone] = useState<null | "passkey" | "totp">(null);
  const [continuing, setContinuing] = useState(false);

  useEffect(() => setPasskeysSupported(isWebAuthnSupported()), []);

  const registerPasskey = async () => {
    setPasskeyError(null);
    setPasskeyBusy(true);
    try {
      const options = await authApi.passkeyRegisterOptions();
      const response = await createPasskey(options);
      await authApi.passkeyRegisterVerify({ response });
      setDone("passkey");
    } catch (err) {
      if (isApiError(err) && err.status === 401) return window.location.assign("/login");
      setPasskeyError(isApiError(err) ? errorMessage(err) : describeWebAuthnError(err));
    } finally {
      setPasskeyBusy(false);
    }
  };

  const startTotp = async () => {
    setTotpError(null);
    setTotpLoading(true);
    try {
      setTotp(await authApi.totpSetup());
    } catch (err) {
      if (isApiError(err) && err.status === 401) return window.location.assign("/login");
      setTotpError(errorMessage(err));
    } finally {
      setTotpLoading(false);
    }
  };

  const enableTotp = async (e: FormEvent) => {
    e.preventDefault();
    const digits = code.replace(/\s/g, "");
    if (!/^\d{6}$/.test(digits)) {
      setCodeError("Enter the 6-digit code shown in your authenticator app.");
      return;
    }
    setCodeError(undefined);
    setTotpError(null);
    setEnabling(true);
    try {
      await authApi.totpEnable({ code: digits });
      setDone("totp");
    } catch (err) {
      setTotpError(
        isApiError(err) && err.status === 400
          ? "That code is not valid. Wait for a new code and try again."
          : errorMessage(err),
      );
    } finally {
      setEnabling(false);
    }
  };

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="success">
          {done === "passkey" ? "Your passkey is set up." : "Your authenticator app is set up."} Two-step
          verification is now on.
        </FormAlert>
        <Button
          size="lg"
          block
          loading={continuing}
          onClick={() => {
            setContinuing(true);
            void goToDestination();
          }}
        >
          Continue
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card
        title="Passkey"
        description="Sign in with your device's screen lock or a security key. Recommended."
        headingLevel={2}
      >
        {passkeyError ? (
          <div className="mb-3">
            <FormAlert>{passkeyError}</FormAlert>
          </div>
        ) : null}
        {passkeysSupported ? (
          <Button block loading={passkeyBusy} onClick={registerPasskey} icon={<Icon name="key" />}>
            Create a passkey
          </Button>
        ) : (
          <p className="text-sm text-fg-muted">
            This browser does not support passkeys. Use an authenticator app instead.
          </p>
        )}
      </Card>

      <Card title="Authenticator app" description="Use an app that generates 6-digit codes." headingLevel={2}>
        {totpError ? (
          <div className="mb-3">
            <FormAlert>{totpError}</FormAlert>
          </div>
        ) : null}
        {!totp ? (
          <Button
            variant="secondary"
            block
            loading={totpLoading}
            onClick={startTotp}
            icon={<Icon name="phone" />}
          >
            Set up an authenticator app
          </Button>
        ) : (
          <div className="flex flex-col gap-4">
            <ol className="flex list-decimal flex-col gap-3 pl-5 text-[0.9375rem]">
              <li>
                Scan this QR code with your authenticator app.
                <div className="mt-3 flex justify-center">
                  <QrCode
                    value={totp.otpauthUri}
                    label="QR code for adding Open Syndicator to an authenticator app"
                  />
                </div>
                <p className="mt-3 text-sm text-fg-muted">
                  On this device?{" "}
                  <a href={totp.otpauthUri} className="inline-flex min-h-tap items-center font-medium">
                    Open in authenticator app
                  </a>
                </p>
              </li>
              <li>
                Or enter this key manually:
                <code className="num mt-2 block rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm break-all select-all">
                  {groupSecret(totp.secret)}
                </code>
              </li>
              <li>Enter the 6-digit code the app shows.</li>
            </ol>
            <form onSubmit={enableTotp} noValidate className="flex flex-col gap-3">
              <Input
                label="Verification code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]*"
                maxLength={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                error={codeError}
              />
              <Button type="submit" block loading={enabling} loadingLabel="Verifying">
                Turn on two-step verification
              </Button>
            </form>
          </div>
        )}
      </Card>
    </div>
  );
}
