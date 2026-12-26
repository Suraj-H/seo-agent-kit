import { projectPage } from "@/server/page";
import { Tabs } from "@/ui/tabs";
import { Top } from "@/ui/top";
export default async function Layout({
  params,
  children,
}: {
  params: Promise<{ org: string; project: string }>;
  children: React.ReactNode;
}) {
  const { user, organizations, organization, project, base } = await projectPage(params);
  return (
    <>
      <Top email={user.email} organizations={organizations} current={organization.id} />
      <Tabs
        label={`Project ${project.name}`}
        items={[
          [base, "Weekly review"],
          [`${base}/sources`, "Sources"],
          [`${base}/content`, "Content"],
          [`${base}/visibility`, "AI visibility"],
          [`${base}/reports`, "Reports"],
          [`${base}/settings`, "Project settings"],
        ]}
      />
      {project.archived && (
        <p className="notice" style={{ margin: "1rem 1.5rem 0" }}>
          This project is archived. You can read it, but nothing new will start.
        </p>
      )}
      {children}
    </>
  );
}
