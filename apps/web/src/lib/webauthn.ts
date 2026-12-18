// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Minimal WebAuthn client helpers. The API returns standard "options JSON" (binary fields as
 * base64url strings); we convert to ArrayBuffers, call navigator.credentials, and serialize the
 * resulting credential back to JSON with base64url fields.
 */
import { base64urlToBytes, bytesToBase64url } from "./base64url";

export interface CredentialDescriptorJSON {
  id: string;
  type: "public-key";
  transports?: string[];
}

export interface RequestOptionsJSON {
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials?: CredentialDescriptorJSON[];
  userVerification?: UserVerificationRequirement;
  extensions?: Record<string, unknown>;
}

export interface CreationOptionsJSON {
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
  timeout?: number;
  excludeCredentials?: CredentialDescriptorJSON[];
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
  extensions?: Record<string, unknown>;
}

export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment?: string | null;
  clientExtensionResults: Record<string, unknown>;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
  };
}

export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment?: string | null;
  clientExtensionResults: Record<string, unknown>;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
  };
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential === "function" &&
    !!navigator.credentials
  );
}

function toDescriptor(d: CredentialDescriptorJSON): PublicKeyCredentialDescriptor {
  return {
    id: base64urlToBytes(d.id),
    type: d.type,
    ...(d.transports ? { transports: d.transports as AuthenticatorTransport[] } : {}),
  };
}

function expectPublicKeyCredential(cred: Credential | null): PublicKeyCredential {
  if (!cred || cred.type !== "public-key") throw new Error("No passkey was returned.");
  return cred as PublicKeyCredential;
}

export async function getPasskeyAssertion(options: RequestOptionsJSON): Promise<AuthenticationResponseJSON> {
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64urlToBytes(options.challenge),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.rpId ? { rpId: options.rpId } : {}),
    ...(options.userVerification ? { userVerification: options.userVerification } : {}),
    ...(options.allowCredentials ? { allowCredentials: options.allowCredentials.map(toDescriptor) } : {}),
    ...(options.extensions ? { extensions: options.extensions as AuthenticationExtensionsClientInputs } : {}),
  };
  const cred = expectPublicKeyCredential(await navigator.credentials.get({ publicKey }));
  const res = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: bytesToBase64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? null,
    clientExtensionResults: { ...cred.getClientExtensionResults() } as Record<string, unknown>,
    response: {
      clientDataJSON: bytesToBase64url(res.clientDataJSON),
      authenticatorData: bytesToBase64url(res.authenticatorData),
      signature: bytesToBase64url(res.signature),
      ...(res.userHandle ? { userHandle: bytesToBase64url(res.userHandle) } : {}),
    },
  };
}

export async function createPasskey(options: CreationOptionsJSON): Promise<RegistrationResponseJSON> {
  const publicKey: PublicKeyCredentialCreationOptions = {
    rp: options.rp,
    user: { ...options.user, id: base64urlToBytes(options.user.id) },
    challenge: base64urlToBytes(options.challenge),
    pubKeyCredParams: options.pubKeyCredParams,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.excludeCredentials
      ? { excludeCredentials: options.excludeCredentials.map(toDescriptor) }
      : {}),
    ...(options.authenticatorSelection ? { authenticatorSelection: options.authenticatorSelection } : {}),
    ...(options.attestation ? { attestation: options.attestation } : {}),
    ...(options.extensions ? { extensions: options.extensions as AuthenticationExtensionsClientInputs } : {}),
  };
  const cred = expectPublicKeyCredential(await navigator.credentials.create({ publicKey }));
  const res = cred.response as AuthenticatorAttestationResponse;
  const transports = typeof res.getTransports === "function" ? res.getTransports() : undefined;
  return {
    id: cred.id,
    rawId: bytesToBase64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? null,
    clientExtensionResults: { ...cred.getClientExtensionResults() } as Record<string, unknown>,
    response: {
      clientDataJSON: bytesToBase64url(res.clientDataJSON),
      attestationObject: bytesToBase64url(res.attestationObject),
      ...(transports ? { transports } : {}),
    },
  };
}

/** Human-readable message for common WebAuthn failures. */
export function describeWebAuthnError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") return "The passkey request was cancelled or timed out.";
    if (err.name === "InvalidStateError") return "This passkey is already registered.";
    if (err.name === "SecurityError") return "Passkeys are not available on this address.";
  }
  return err instanceof Error ? err.message : "The passkey request failed.";
}
