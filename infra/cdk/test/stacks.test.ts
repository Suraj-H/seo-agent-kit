import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { DevStack } from "../lib/dev";
import { DeployIdentityStack } from "../lib/identity";

// Each stack gets its own app, because reading a template closes that app for changes.
const env = { account: "111111111111", region: "ap-south-1" };
const d = (c: string) => `sha256:${c.repeat(64)}`;
const stack = (startServices: boolean) =>
  Template.fromStack(
    new DevStack(new App(), "Dev", {
      env,
      startServices,
      monthlyBudgetUsd: 130,
      host: "dev.example.com",
      certificateArn: "arn:aws:acm:ap-south-1:111111111111:certificate/x",
      alarmEmail: "a@example.com",
      images: { web: d("a"), worker: d("b"), migrate: d("c") },
    }),
  );
const dev = stack(true);
const identity = Template.fromStack(
  new DeployIdentityStack(new App(), "Identity", {
    env,
    workspace: "w",
    workspaceId: "wid",
    repositoryId: "rid",
    imagesEnvironmentId: "img",
  }),
);
type Rule = { CidrIp?: string; CidrIpv6?: string; FromPort?: number };
type Resource = { Type: string; Properties: Record<string, unknown> };
const all = (type: string) => Object.values(dev.findResources(type)) as Resource[];

test("the database is private, encrypted, backed up and protected", () => {
  dev.hasResource("AWS::RDS::DBInstance", {
    DeletionPolicy: "Snapshot",
    Properties: { PubliclyAccessible: false, StorageEncrypted: true, DeletionProtection: true, BackupRetentionPeriod: 7 },
  });
  dev.hasResourceProperties("AWS::RDS::DBParameterGroup", { Parameters: Match.objectLike({ "rds.force_ssl": "1" }) });
});

test("only HTTPS on the load balancer is open to the internet", () => {
  const open: number[] = [];
  for (const g of all("AWS::EC2::SecurityGroup"))
    for (const r of (g.Properties.SecurityGroupIngress ?? []) as Rule[])
      if (r.CidrIp === "0.0.0.0/0" || r.CidrIpv6) open.push(r.FromPort ?? -1);
  for (const g of all("AWS::EC2::SecurityGroupIngress")) assert.ok(!(g.Properties as Rule).CidrIp);
  assert.deepEqual(open, [443]);
  dev.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 1);
});

test("tasks have no public address and roll back a failed deployment", () => {
  const services = all("AWS::ECS::Service");
  assert.equal(services.length, 2);
  for (const s of services) {
    const text = JSON.stringify(s.Properties);
    assert.match(text, /"AssignPublicIp":"DISABLED"/);
    assert.match(text, /"Rollback":true/);
  }
});

test("images are pinned by digest and settings hold no secret values", () => {
  for (const t of all("AWS::ECS::TaskDefinition")) {
    const [container] = t.Properties.ContainerDefinitions as {
      Name: string;
      Image: unknown;
      Environment: { Name: string }[];
      Secrets: { Name: string }[];
    }[];
    assert.match(JSON.stringify(container!.Image), /@sha256:/);
    for (const e of container!.Environment) assert.doesNotMatch(e.Name, /SECRET|PASSWORD|TOKEN_KEY$|API_KEY/);
    const names = container!.Secrets.map((s) => s.Name).join();
    if (container!.Name === "worker") assert.doesNotMatch(names, /BETTER_AUTH|APP_DATABASE|AUTH_DATABASE|ADMIN/);
    if (container!.Name === "web") assert.doesNotMatch(names, /WORKER|OWNER|ADMIN/);
  }
  dev.hasResourceProperties("AWS::ECS::TaskDefinition", {
    ContainerDefinitions: [
      Match.objectLike({ Name: "worker", Environment: Match.arrayWith([{ Name: "ALLOW_PAID_CALLS", Value: "false" }]) }),
    ],
  });
});

test("buckets are private and no policy allows everything", () => {
  for (const b of all("AWS::S3::Bucket"))
    assert.deepEqual(b.Properties.PublicAccessBlockConfiguration, {
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
  for (const template of [dev, identity])
    for (const p of Object.values(template.findResources("AWS::IAM::Policy")) as Resource[]) {
      for (const s of (p.Properties.PolicyDocument as { Statement: { Action: string | string[] }[] }).Statement)
        assert.ok(![s.Action].flat().includes("*"));
    }
});

test("Bitbucket can take one role, only from the image environment, and it can only push images", () => {
  const roles = Object.values(identity.findResources("AWS::IAM::Role")) as Resource[];
  assert.equal(roles.length, 1);
  assert.deepEqual(JSON.stringify(roles[0]!.Properties.AssumeRolePolicyDocument).match(/\{rid\}:\{\w+\}:\*/g), ["{rid}:{img}:*"]);
  assert.doesNotMatch(JSON.stringify(identity.findResources("AWS::IAM::Policy")), /sts:AssumeRole/);
  identity.resourceCountIs("AWS::IAM::AccessKey", 0);
});

test("the first deployment starts no service, because its secrets and tables do not exist yet", () => {
  const counts = (t: Template) => (Object.values(t.findResources("AWS::ECS::Service")) as Resource[]).map((s) => s.Properties.DesiredCount);
  assert.deepEqual(
    [counts(stack(false)), counts(dev)],
    [
      [0, 0],
      [1, 1],
    ],
  );
});

test("a web outage with no running task still raises an alarm", () => {
  dev.hasResourceProperties("AWS::CloudWatch::Alarm", {
    MetricName: "HealthyHostCount",
    ComparisonOperator: "LessThanThreshold",
    TreatMissingData: "breaching",
  });
  dev.resourceCountIs("AWS::RDS::EventSubscription", 1);
  dev.resourceCountIs("AWS::Budgets::Budget", 1);
});
