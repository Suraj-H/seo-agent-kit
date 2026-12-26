import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, Tags } from "aws-cdk-lib";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export const repositories = { web: "sak/web", worker: "sak/worker", migrate: "sak/migrate" } as const;
type Props = StackProps & {
  workspace: string;
  workspaceId: string;
  repositoryId: string;
  imagesEnvironmentId: string;
  deployEnvironmentId: string;
};

/** Image repositories, and two short-lived Bitbucket roles: one may push images, one may deploy dev. No access keys. */
export class DeployIdentityStack extends Stack {
  constructor(scope: Construct, id: string, props: Props) {
    super(scope, id, props);
    Tags.of(this).add("project", "seo-agent-kit");
    const issuer = `api.bitbucket.org/2.0/workspaces/${props.workspace}/pipelines-config/identity/oidc`;
    const provider = new iam.OidcProviderNative(this, "Bitbucket", {
      url: `https://${issuer}`,
      clientIds: [`ari:cloud:bitbucket::workspace/${props.workspaceId}`],
    });
    const trust = (subject: string) =>
      new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: { [`${issuer}:aud`]: `ari:cloud:bitbucket::workspace/${props.workspaceId}` },
        StringLike: { [`${issuer}:sub`]: subject },
      });
    // Each role trusts one Bitbucket environment, so the image step cannot deploy. A step can name any environment that its
    // branch may use, so both environments must be limited to the main branch and to admins. See docs/operations.md.
    const subject = (environment: string) => `{${props.repositoryId}}:{${environment}}:*`;
    const push = new iam.Role(this, "PushImages", {
      assumedBy: trust(subject(props.imagesEnvironmentId)),
      maxSessionDuration: Duration.hours(1),
    });
    const deploy = new iam.Role(this, "DeployDev", {
      assumedBy: trust(subject(props.deployEnvironmentId)),
      maxSessionDuration: Duration.hours(1),
    });
    for (const [name, repositoryName] of Object.entries(repositories)) {
      const repository = new ecr.Repository(this, `Repository${name}`, {
        repositoryName,
        imageScanOnPush: true,
        imageTagMutability: ecr.TagMutability.IMMUTABLE,
        removalPolicy: RemovalPolicy.RETAIN,
        lifecycleRules: [{ maxImageCount: 20 }],
      });
      repository.grantPullPush(push);
    }
    // The CDK bootstrap roles hold the real permissions. This role may only assume them.
    deploy.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: ["deploy", "file-publishing", "lookup"].map(
          (r) => `arn:aws:iam::${this.account}:role/cdk-hnb659fds-${r}-role-${this.account}-${this.region}`,
        ),
      }),
    );
    new CfnOutput(this, "PushRoleArn", { value: push.roleArn });
    new CfnOutput(this, "DeployRoleArn", { value: deploy.roleArn });
  }
}
