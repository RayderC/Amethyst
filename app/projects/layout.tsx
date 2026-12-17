import { redirect } from "next/navigation";
import { isPrivate, pageUser } from "@/lib/siteMode";

export const dynamic = "force-dynamic";

/** On a private site, projects are for signed-in people only. */
export default async function ProjectsLayout({ children }: { children: React.ReactNode }) {
  if (isPrivate() && !(await pageUser())) redirect("/login");
  return children;
}
