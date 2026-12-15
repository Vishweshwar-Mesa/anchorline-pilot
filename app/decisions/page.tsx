import { redirect } from "next/navigation";

/** Old address of the committee page. */
export default function DecisionsRedirect() {
  redirect("/committee");
}
