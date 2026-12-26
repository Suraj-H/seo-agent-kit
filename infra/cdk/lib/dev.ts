import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, Tags } from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cw from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elb from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { ServicePrincipal } from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as secrets from "aws-cdk-lib/aws-secretsmanager";
import * as sns from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";
import type { Construct } from "constructs";
import { repositories } from "./identity";

type Props = StackProps & {
  host: string;
  certificateArn: string;
  alarmEmail: string;
  startServices: boolean;
  monthlyBudgetUsd: number;
  images: Record<keyof typeof repositories, string>;
};
const database = "sak";
const VPC_CIDR = "10.40.0.0/16";

export class DevStack extends Stack {
  constructor(scope: Construct, id: string, props: Props) {
    super(scope, id, props);
    Tags.of(this).add("project", "seo-agent-kit");
    Tags.of(this).add("environment", "dev");
    const key = new kms.Key(this, "Key", {
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
      description: "SEO Agent Kit dev data and secrets",
    });

    // One NAT gateway keeps dev cheaper. It is a single point of failure that production should not copy.
    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr(VPC_CIDR),
      maxAzs: 2,
      natGateways: 1,
      restrictDefaultSecurityGroup: false,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24, mapPublicIpOnLaunch: false },
        { name: "tasks", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: "database", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    vpc.addGatewayEndpoint("S3", { service: ec2.GatewayVpcEndpointAwsService.S3 });
    const group = (name: string, description: string) => new ec2.SecurityGroup(this, name, { vpc, description, allowAllOutbound: false });
    const [balancerGroup, webGroup, workerGroup, migrateGroup, databaseGroup] = [
      group("BalancerGroup", "Load balancer"),
      group("WebGroup", "Web tasks"),
      group("WorkerGroup", "Worker tasks"),
      group("MigrateGroup", "Migration task"),
      group("DatabaseGroup", "PostgreSQL"),
    ];
    balancerGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS from the internet");
    balancerGroup.addEgressRule(webGroup, ec2.Port.tcp(3000), "To web tasks");
    webGroup.addIngressRule(balancerGroup, ec2.Port.tcp(3000), "From the load balancer only");
    for (const task of [webGroup, workerGroup, migrateGroup]) {
      task.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS to AWS and approved APIs");
      task.addEgressRule(databaseGroup, ec2.Port.tcp(5432), "To PostgreSQL");
      databaseGroup.addIngressRule(task, ec2.Port.tcp(5432), "PostgreSQL from this task type");
    }

    const engine = rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.of("18", "18") });
    const db = new rds.DatabaseInstance(this, "Database", {
      engine,
      databaseName: "postgres_admin",
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: { subnetGroupName: "database" },
      securityGroups: [databaseGroup],
      credentials: rds.Credentials.fromGeneratedSecret("sak_admin", { encryptionKey: key }),
      storageEncrypted: true,
      storageEncryptionKey: key,
      allocatedStorage: 20,
      maxAllocatedStorage: 50,
      storageType: rds.StorageType.GP3,
      multiAz: false,
      publiclyAccessible: false,
      backupRetention: Duration.days(7),
      deletionProtection: true,
      removalPolicy: RemovalPolicy.SNAPSHOT,
      autoMinorVersionUpgrade: true,
      copyTagsToSnapshot: true,
      parameterGroup: new rds.ParameterGroup(this, "DatabaseParameters", {
        engine,
        parameters: { "rds.force_ssl": "1", log_min_duration_statement: "1000", log_parameter_max_length: "0" },
      }),
      cloudwatchLogsExports: ["postgresql"],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
    });

    const password = (role: string) =>
      new secrets.Secret(this, `Password${role}`, {
        encryptionKey: key,
        description: `Database password for ${role}`,
        generateSecretString: { excludePunctuation: true, passwordLength: 40 },
      });
    const passwords = Object.fromEntries(
      ["auth_owner", "app_owner", "web_auth", "web_app", "worker"].map((r) => [r, password(r)]),
    ) as Record<string, secrets.Secret>;
    // An operator fills these by hand after the first deployment. The template never contains a value.
    const manual = (name: string, description: string) => new secrets.Secret(this, name, { encryptionKey: key, description });
    const webKeys = manual("WebKeys", "JSON: BETTER_AUTH_SECRET, TOKEN_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET");
    const workerKeys = manual("WorkerKeys", "JSON: TOKEN_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and approved provider keys only");

    const cluster = new ecs.Cluster(this, "Cluster", { vpc, containerInsightsV2: ecs.ContainerInsights.DISABLED });
    const address = (user: string) =>
      `postgres://${user}@${db.dbInstanceEndpointAddress}:5432/${database}?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`;
    const from = ecs.Secret.fromSecretsManager;
    const shared = { APP_ENV: "dev", INTEGRATION_MODE: "live", ALLOW_PAID_CALLS: "false" };
    const task = (
      name: "web" | "worker" | "migrate",
      size: { cpu: number; memoryLimitMiB: number },
      environment: Record<string, string>,
      secret: Record<string, ecs.Secret>,
    ) => {
      const definition = new ecs.FargateTaskDefinition(this, `${name}Task`, {
        ...size,
        runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
      });
      const repository = ecr.Repository.fromRepositoryName(this, `${name}Images`, repositories[name]);
      const logGroup = new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      definition.addContainer(name, {
        image: ecs.ContainerImage.fromEcrRepository(repository, props.images[name]),
        environment,
        secrets: secret,
        logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: name }),
        readonlyRootFilesystem: name === "worker",
        stopTimeout: Duration.seconds(110),
        portMappings: name === "web" ? [{ containerPort: 3000 }] : [],
      });
      return { definition, logGroup };
    };
    const small = { cpu: 256, memoryLimitMiB: 512 };
    const google = (s: secrets.Secret) => ({
      TOKEN_KEY: from(s, "TOKEN_KEY"),
      GOOGLE_CLIENT_ID: from(s, "GOOGLE_CLIENT_ID"),
      GOOGLE_CLIENT_SECRET: from(s, "GOOGLE_CLIENT_SECRET"),
    });
    const { definition: webTask } = task(
      "web",
      { cpu: 512, memoryLimitMiB: 1024 },
      {
        ...shared,
        BETTER_AUTH_URL: `https://${props.host}`,
        TRUSTED_PROXIES: vpc.publicSubnets.map((s) => s.ipv4CidrBlock).join(","),
        TOKEN_KEY_REFERENCE: "dev-1",
        AUTH_DATABASE_URL: address("web_auth"),
        APP_DATABASE_URL: address("web_app"),
      },
      {
        AUTH_DATABASE_PASSWORD: from(passwords.web_auth!),
        APP_DATABASE_PASSWORD: from(passwords.web_app!),
        BETTER_AUTH_SECRET: from(webKeys, "BETTER_AUTH_SECRET"),
        ...google(webKeys),
      },
    );
    const { definition: workerTask, logGroup: workerLogs } = task(
      "worker",
      small,
      { ...shared, GLOBAL_DAILY_COST_CAP_USD: "0", WORKER_DATABASE_URL: address("worker") },
      { WORKER_DATABASE_PASSWORD: from(passwords.worker!), ...google(workerKeys) },
    );
    const { definition: migrateTask } = task(
      "migrate",
      small,
      { DB_HOST: db.dbInstanceEndpointAddress, DB_NAME: database },
      {
        DB_ADMIN_USER: from(db.secret!, "username"),
        DB_ADMIN_PASSWORD: from(db.secret!, "password"),
        ...Object.fromEntries(Object.entries(passwords).map(([r, s]) => [`PASSWORD_${r.toUpperCase()}`, from(s)])),
      },
    );

    const service = (
      name: string,
      taskDefinition: ecs.FargateTaskDefinition,
      securityGroup: ec2.SecurityGroup,
      minHealthyPercent: number,
    ) =>
      new ecs.FargateService(this, name, {
        cluster,
        taskDefinition,
        desiredCount: props.startServices ? 1 : 0,
        assignPublicIp: false,
        vpcSubnets: { subnetGroupName: "tasks" },
        securityGroups: [securityGroup],
        minHealthyPercent,
        maxHealthyPercent: 200,
        circuitBreaker: { rollback: true },
        enableExecuteCommand: false,
      });
    const web = service("Web", webTask, webGroup, 100);
    const worker = service("Worker", workerTask, workerGroup, 0);

    const balancerLogs = new s3.Bucket(this, "BalancerLogs", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ expiration: Duration.days(30) }],
    });
    const balancer = new elb.ApplicationLoadBalancer(this, "Balancer", {
      vpc,
      internetFacing: true,
      securityGroup: balancerGroup,
      vpcSubnets: { subnetGroupName: "public" },
      dropInvalidHeaderFields: true,
      deletionProtection: true,
    });
    balancer.logAccessLogs(balancerLogs);
    const listener = balancer.addListener("Https", {
      port: 443,
      open: false,
      certificates: [acm.Certificate.fromCertificateArn(this, "Certificate", props.certificateArn)],
      sslPolicy: elb.SslPolicy.RECOMMENDED_TLS,
      defaultAction: elb.ListenerAction.fixedResponse(404),
    });
    const target = listener.addTargets("WebTarget", {
      priority: 1,
      conditions: [elb.ListenerCondition.hostHeaders([props.host])],
      port: 3000,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [web],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: { path: "/api/health", healthyThresholdCount: 2, interval: Duration.seconds(15) },
    });

    const alerts = new sns.Topic(this, "Alerts", { masterKey: key });
    alerts.addSubscription(new EmailSubscription(props.alarmEmail));
    key.grantEncryptDecrypt(new ServicePrincipal("cloudwatch.amazonaws.com"));
    const alarm = (
      name: string,
      metric: cw.IMetric,
      threshold: number,
      comparison = cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      missing = cw.TreatMissingData.NOT_BREACHING,
    ) =>
      new cw.Alarm(this, name, {
        metric,
        threshold,
        evaluationPeriods: 3,
        comparisonOperator: comparison,
        treatMissingData: missing,
      }).addAlarmAction(new SnsAction(alerts));
    const minute = { period: Duration.minutes(1) };
    alarm("WebErrors", balancer.metrics.httpCodeTarget(elb.HttpCodeTarget.TARGET_5XX_COUNT, minute), 5);
    alarm("WebUnhealthy", target.metrics.unhealthyHostCount(minute), 1);
    // With no running task there is no unhealthy host and no target error, so silence has to count as a failure.
    alarm("WebDown", target.metrics.healthyHostCount(minute), 1, cw.ComparisonOperator.LESS_THAN_THRESHOLD, cw.TreatMissingData.BREACHING);
    alarm("WebSlow", target.metrics.targetResponseTime({ ...minute, statistic: "p95" }), 2);
    alarm("DatabaseStorage", db.metricFreeStorageSpace(), 3 * 1024 ** 3, cw.ComparisonOperator.LESS_THAN_THRESHOLD);
    alarm("DatabaseConnections", db.metricDatabaseConnections(), 60);
    alarm(
      "WorkerStopped",
      worker.metricCpuUtilization(minute),
      0,
      cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      cw.TreatMissingData.BREACHING,
    );

    // A worker that runs but cannot claim or save work writes errors and looks healthy otherwise.
    const workerErrors = workerLogs.addMetricFilter("WorkerErrors", {
      filterPattern: logs.FilterPattern.stringValue("$.level", "=", "ERROR"),
      metricNamespace: "seo-agent-kit/dev",
      metricName: "WorkerErrors",
    });
    alarm("WorkerErrorsAlarm", workerErrors.metric({ ...minute, statistic: "Sum" }), 1);

    key.grantEncryptDecrypt(new ServicePrincipal("events.rds.amazonaws.com"));
    alerts.grantPublish(new ServicePrincipal("events.rds.amazonaws.com"));
    new rds.CfnEventSubscription(this, "DatabaseEvents", {
      snsTopicArn: alerts.topicArn,
      sourceType: "db-instance",
      sourceIds: [db.instanceIdentifier],
      eventCategories: ["availability", "backup", "failure", "low storage", "recovery"],
    });
    new budgets.CfnBudget(this, "MonthlyBudget", {
      budget: { budgetType: "COST", timeUnit: "MONTHLY", budgetLimit: { amount: props.monthlyBudgetUsd, unit: "USD" } },
      notificationsWithSubscribers: (["ACTUAL", "FORECASTED"] as const).map((notificationType) => ({
        notification: { notificationType, comparisonOperator: "GREATER_THAN", threshold: 90, thresholdType: "PERCENTAGE" },
        subscribers: [{ subscriptionType: "EMAIL", address: props.alarmEmail }],
      })),
    });

    new CfnOutput(this, "BalancerAddress", { value: balancer.loadBalancerDnsName });
    new CfnOutput(this, "MigrateCommand", {
      value: `aws ecs run-task --region ${this.region} --cluster ${cluster.clusterName} --launch-type FARGATE --task-definition ${migrateTask.taskDefinitionArn} --network-configuration 'awsvpcConfiguration={subnets=[${vpc.privateSubnets.map((s) => s.subnetId).join(",")}],securityGroups=[${migrateGroup.securityGroupId}],assignPublicIp=DISABLED}'`,
    });
  }
}
