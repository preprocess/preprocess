import { ApiError, orgApi } from "../auth/client";

// Every plan, Free included, starts at Autumn's checkout, which takes a card
// (spec 16a). Where billing is off, or before it holds for the organization,
// the API answers 404, and these give null.

/** Checkout for Free in a new organization, or null to carry on. */
export async function freeCheckout(organizationId: string, next: string) {
  try {
    const { url } = await orgApi<{ url: string }>(
      organizationId,
      "/billing/checkout",
      {
        method: "POST",
        body: JSON.stringify({
          plan: "free",
          returnTo: `${window.location.origin}${next}`,
        }),
      },
    );
    return url;
  } catch (cause) {
    if (cause instanceof ApiError && [404, 409].includes(cause.status))
      return null;
    throw cause;
  }
}
