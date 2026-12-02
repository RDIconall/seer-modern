/**
 * The domain of a bare email address, lowercased, or "" when the address is
 * not exactly one local part, one at-sign and one plain DNS domain.
 *
 * A From header is whatever the sender typed. `pat@rditrials.com@attacker.example`
 * authenticates as attacker.example, so crediting it to the text after the
 * first at-sign hands an outsider the user's own organization. An address
 * that cannot be read one way has no domain, and so is never internal and
 * never anyone's counterparty.
 */
export function addressDomain(email: string | null | undefined): string {
  const address = (email ?? "").trim().toLowerCase();
  if (NOT_BARE.test(address)) return "";
  const at = address.indexOf("@");
  if (at <= 0 || at !== address.lastIndexOf("@")) return "";
  const domain = address.slice(at + 1);
  return DOMAIN.test(domain) ? domain : "";
}

/** Header syntax left in the string means it was never parsed to one address. */
const NOT_BARE = /[\s<>()[\],;:\\]/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
