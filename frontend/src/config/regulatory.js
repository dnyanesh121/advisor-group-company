/**
 * Regulatory identifiers shown on the website.
 *
 * AMFI_ARN: the AMFI Registration Number (ARN) of First Advisors as a mutual fund distributor,
 * for example 'ARN-123456'. It MUST come from the business (the AMFI registration certificate);
 * never invent or guess it. Until it is supplied the mutual-fund disclaimer is shown without an
 * ARN rather than with a placeholder. Supplying it is a pre-launch business action
 * (docs/confluence/16-known-issues-pending-decisions.md, item A2).
 */
export const AMFI_ARN = '';

const ARN_FORMAT = /^ARN-[0-9]{1,10}$/;

/** True for a well-formed ARN ('ARN-' followed by digits). */
export function isValidArn(value) {
  return typeof value === 'string' && ARN_FORMAT.test(value);
}

/**
 * The mutual-fund distributor sentence. With a valid ARN it is included; with no ARN (or a
 * malformed one) the sentence is shown without it, never with a placeholder value.
 */
export function amfiDistributorStatement(arn = AMFI_ARN) {
  const base = 'First Advisors is an AMFI-registered mutual fund distributor';
  return isValidArn(arn) ? `${base} (${arn}).` : `${base}.`;
}
