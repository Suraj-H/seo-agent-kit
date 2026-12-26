import { App } from "aws-cdk-lib";
import { DevStack } from "./lib/dev";
import { DeployIdentityStack } from "./lib/identity";

const app = new App({ outdir: process.env.CDK_OUTDIR ?? "cdk.out" });
// Synthesis works offline with placeholders. A deployment must pass every value with -c name=value.
const value = (name: string, placeholder: string) => (app.node.tryGetContext(name) as string | undefined) ?? placeholder;
const env = { account: value("account", "111111111111"), region: "ap-south-1" };
const digest = `sha256:${"0".repeat(64)}`;

new DeployIdentityStack(app, "SakDeployIdentity", {
  env,
  workspace: value("bitbucketWorkspace", "example-workspace"),
  workspaceId: value("bitbucketWorkspaceId", "00000000-0000-0000-0000-000000000000"),
  repositoryId: value("bitbucketRepositoryId", "00000000-0000-0000-0000-000000000000"),
  imagesEnvironmentId: value("bitbucketImagesEnvironmentId", "00000000-0000-0000-0000-000000000001"),
});
new DevStack(app, "SakDev", {
  env,
  host: value("host", "seo-dev.example.com"),
  certificateArn: value("certificateArn", `arn:aws:acm:ap-south-1:${env.account}:certificate/00000000-0000-0000-0000-000000000000`),
  // The first deployment has no secrets and no tables yet, so it must not start the services.
  startServices: value("firstDeploy", "false") !== "true",
  monthlyBudgetUsd: Number(value("monthlyBudgetUsd", "130")),
  alarmEmail: value("alarmEmail", "alerts@example.com"),
  images: { web: value("webDigest", digest), worker: value("workerDigest", digest), migrate: value("migrateDigest", digest) },
});
app.synth();
