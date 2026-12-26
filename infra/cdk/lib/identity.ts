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
};

/** Image repositories, and one short-lived Bitbucket role that may only push images. A person deploys. No access keys. */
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
    // A step can name any environment that its branch may use, so this one must be limited to the main branch and to
    // admins. Bitbucket offers those limits on the Premium plan only. See docs/operations.md.
    const push = new iam.Role(this, "PushImages", {
      assumedBy: trust(`{${props.repositoryId}}:{${props.imagesEnvironmentId}}:*`),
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
      repository.grant(push, "ecr:DescribeImages", "ecr:DescribeImageScanFindings");
    }
    new CfnOutput(this, "PushRoleArn", { value: push.roleArn });
  }
}
