import { redirect } from "next/navigation";
import { CLIENT_HOME_PATH } from "@/lib/private-client";

// The old read-only portal. Private clients are full members now; an old link lands on the regular site.
export default function LegacyPortalPage() {
  redirect(CLIENT_HOME_PATH);
}
