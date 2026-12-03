import { normalizeEmail, parseAddress } from "@mail/shared";

/**
 * Recipient resolution for inbound mail.
 *
 * The envelope recipient is authoritative: `To:` headers are forgeable and may
 * list several addresses, so they are never used to pick the mailbox. Sub-
 * addressing (`user+tag@example.com`) is supported by falling back to the base
 * address when the tagged form is unknown.
 */

/** Removes a `+tag` suffix from the local part, preserving the domain. */
export function stripPlusTag(address: string): string {
  const at = address.lastIndexOf("@");
  if (at < 1) return address;

  const local = address.slice(0, at);
  const plus = local.indexOf("+");
  if (plus <= 0) return address;

  return `${local.slice(0, plus)}${address.slice(at)}`;
}

/**
 * Candidate lookup keys, in priority order: the exact address first, then the
 * base address without a sub-address tag. Duplicates are dropped.
 */
export function recipientCandidates(to: string): string[] {
  const raw = to.trim();
  if (raw.length === 0) return [];

  const parsed = parseAddress(raw);
  const exact = normalizeEmail(parsed ? parsed.email : raw);
  if (exact.length === 0) return [];

  const candidates = [exact];
  const base = stripPlusTag(exact);
  if (base !== exact) candidates.push(base);
  return candidates;
}

/**
 * Picks the mailbox address that should be stored as the message recipient.
 * When the message was addressed to a sub-address, the envelope form is kept so
 * the UI can show exactly how it arrived.
 */
export function deliveryAddress(to: string, resolvedAddress: string): string {
  const exact = recipientCandidates(to)[0];
  return exact && exact.length > 0 ? exact : resolvedAddress;
}
