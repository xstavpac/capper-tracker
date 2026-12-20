import { redirect } from "next/navigation";
import { MEMBERSHIP_PATH } from "@/lib/private-client";

// The membership page's old address (crypto checkouts started before the move return here). Keeps ?paid=1.
export default function LegacyPortalMembershipPage({ searchParams }: { searchParams: { paid?: string } }) {
  redirect(searchParams.paid === "1" ? `${MEMBERSHIP_PATH}?paid=1` : MEMBERSHIP_PATH);
}
