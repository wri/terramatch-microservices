import { Duration, Stack, StackProps, Tags } from "aws-cdk-lib";
import { ISecurityGroup, ISubnet, PrivateSubnet, SecurityGroup, Vpc } from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";
import { LogGroup } from "aws-cdk-lib/aws-logs";
import { Repository } from "aws-cdk-lib/aws-ecr";
import {
  Cluster,
  ContainerImage,
  FargateService,
  FargateTaskDefinition,
  ICluster,
  LogDriver
} from "aws-cdk-lib/aws-ecs";
import {
  ApplicationLoadBalancedFargateService,
  ApplicationLoadBalancedFargateServiceProps
} from "aws-cdk-lib/aws-ecs-patterns";
import { IRole, Role } from "aws-cdk-lib/aws-iam";
import { upperFirst } from "lodash";
import { Certificate } from "aws-cdk-lib/aws-certificatemanager";
import { HostedZone } from "aws-cdk-lib/aws-route53";
import { ListenerCertificate } from "aws-cdk-lib/aws-elasticloadbalancingv2";

const extractFromEnv = (...names: string[]) =>
  names.map(name => {
    const value = process.env[name];
    if (value == null) throw new Error(`No ${name} defined`);
    return value;
  });

type Mutable<T> = {
  -readonly [P in keyof T]: T[P];
};

// Recommendations for optimal pricing from AWs
const RIGHTSIZE_RECOMMENDATIONS: Record<string, Record<string, ApplicationLoadBalancedFargateServiceProps>> = {
  "research-service": {
    prod: {
      cpu: 1024,
      memoryLimitMiB: 2048
    }
  },
  "entity-service": {
    prod: {
      cpu: 512,
      memoryLimitMiB: 1024,
      desiredCount: 2,
      minHealthyPercent: 50
    },
    staging: {
      cpu: 512,
      memoryLimitMiB: 1024,
      desiredCount: 2,
      minHealthyPercent: 50
    }
  },
  "entity-service-scheduled-exports": {
    prod: {
      cpu: 512,
      memoryLimitMiB: 1024
    }
  }
};

const SOCKET_SERVICE = "user-service";
const TERRAMATCH_ORG_CERTIFICATE_ARN =
  "arn:aws:acm:eu-west-1:603634817705:certificate/9b5ba349-6969-4013-9868-95f69312d2c4";
const MARKETPLACE_API_ZONE_NAME = "wri-restoration-marketplace-api.com";
const MARKETPLACE_API_ZONE_ID = "Z060717237NZEF5G1LBC6";
const MARKETPLACE_API_CERTIFICATE_ARN =
  "arn:aws:acm:eu-west-1:603634817705:certificate/66b77483-46c3-496b-b66b-8f8a238f1e34";

const customizeFargate = (service: string, env: string, props: Mutable<ApplicationLoadBalancedFargateServiceProps>) => {
  const recommendation = RIGHTSIZE_RECOMMENDATIONS[service]?.[env];
  if (recommendation != null) {
    return { ...props, ...recommendation };
  }

  return props;
};

type WorkerServiceProps = {
  name: string;
  env: string;
  worker: string;
  cluster: ICluster;
  image: ContainerImage;
  executionRole: IRole;
  securityGroups: ISecurityGroup[];
  subnets: ISubnet[];
};

export class ServiceStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const [env, service, imageTag] = extractFromEnv("TM_ENV", "TM_SERVICE", "IMAGE_TAG");
    const envName = upperFirst(env);
    // Set for a worker deployment: the service's image, run with WORKER set so that it only processes
    // that worker's queue, and with no load balancer.
    const worker = process.env.TM_WORKER;

    // Identify the most recently updated service docker image
    const repository = Repository.fromRepositoryName(
      this,
      `Terramatch Microservices ${envName}`,
      `terramatch-microservices/${service}-${env}`
    );
    const image = ContainerImage.fromEcrRepository(repository, imageTag);

    // Identify our pre-configured cluster.
    const vpc = Vpc.fromLookup(this, "wri-terramatch-vpc", {
      vpcId: "vpc-0beac5973796d96b1"
    });
    const cluster = Cluster.fromClusterAttributes(this, "terramatch-microservices", {
      clusterName: "terramatch-microservices",
      clusterArn: "arn:aws:ecs:eu-west-1:603634817705:cluster/terramatch-microservices",
      vpc
    });

    // The staging redis security group has an inconsistent name
    const redisSecurityGroup = env === "staging" ? "chache-stage" : `cache-${env}`;
    const securityGroups = [
      SecurityGroup.fromLookupByName(this, "default", "default", vpc),
      SecurityGroup.fromLookupByName(this, `db-${env}`, `db-${env}`, vpc),
      SecurityGroup.fromLookupByName(this, redisSecurityGroup, redisSecurityGroup, vpc)
    ];
    const privateSubnets = [
      PrivateSubnet.fromPrivateSubnetAttributes(this, "eu-west-1a", {
        subnetId: "subnet-065992a829eb772a3",
        routeTableId: "rtb-07f85b7827c451bc9"
      }),
      PrivateSubnet.fromPrivateSubnetAttributes(this, "eu-west-1b", {
        subnetId: "subnet-0f48d0681051fa49a",
        routeTableId: "rtb-06afefb0f592f11d6"
      })
    ];

    const executionRole = Role.fromRoleName(this, `ecsTaskExecutionRole-${env}`, `ecsTaskExecutionRole-${env}`);

    if (worker != null) {
      this.createWorkerService({
        name: `${service}-${worker}`,
        env,
        worker,
        cluster,
        image,
        executionRole,
        securityGroups,
        subnets: privateSubnets
      });
      return;
    }

    const serviceProps: Mutable<ApplicationLoadBalancedFargateServiceProps> = {
      serviceName: `terramatch-${service}-${env}`,
      cluster,
      // These are the recommended defaults by Amazon Rightsize in the billing console
      cpu: 256,
      memoryLimitMiB: 512,
      desiredCount: 1,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      enableExecuteCommand: true,
      taskImageOptions: {
        image,
        family: `terramatch-${service}-${env}`,
        containerName: `terramatch-${service}-${env}`,
        logDriver: LogDriver.awsLogs({
          logGroup: LogGroup.fromLogGroupName(this, `${service}-${env}`, `ecs/${service}-${env}`),
          streamPrefix: `${service}-${env}`
        }),
        executionRole
      },
      securityGroups: securityGroups,
      taskSubnets: { subnets: privateSubnets },
      assignPublicIp: false,
      publicLoadBalancer: false,
      loadBalancerName: `${service}-${env}`,
      circuitBreaker: { enable: true, rollback: true }
    };

    // For the websocket service, we have to make the load balancer public for direct socket
    // connection. Running websockets through Api Gateway to a load balancer is not supported.
    if (service === SOCKET_SERVICE) {
      serviceProps.publicLoadBalancer = true;
      serviceProps.loadBalancerName = `${service}-${env}-public`;
      serviceProps.redirectHTTP = true;
      serviceProps.certificate = Certificate.fromCertificateArn(
        this,
        "*.terramatch.org certificate",
        TERRAMATCH_ORG_CERTIFICATE_ARN
      );
      // Creates an alias A record that follows the ALB, so the public hostname survives ALB replacement.
      serviceProps.domainName = `${service}-${env}.${MARKETPLACE_API_ZONE_NAME}`;
      serviceProps.domainZone = HostedZone.fromHostedZoneAttributes(this, MARKETPLACE_API_ZONE_NAME, {
        hostedZoneId: MARKETPLACE_API_ZONE_ID,
        zoneName: MARKETPLACE_API_ZONE_NAME
      });
    }

    // Create a load-balanced Fargate service and make it public
    const fargateService = new ApplicationLoadBalancedFargateService(
      this,
      `terramatch-${service}-${env}`,
      customizeFargate(service, env, serviceProps)
    );
    fargateService.targetGroup.configureHealthCheck({
      path: "/health",
      interval: Duration.seconds(5),
      timeout: Duration.seconds(3)
    });
    fargateService.targetGroup.setAttribute("deregistration_delay.timeout_seconds", "45");
    if (service === SOCKET_SERVICE) {
      fargateService.targetGroup.enableCookieStickiness(Duration.days(1));
      fargateService.listener.addCertificates(`*.${MARKETPLACE_API_ZONE_NAME} certificate`, [
        ListenerCertificate.fromArn(MARKETPLACE_API_CERTIFICATE_ARN)
      ]);
    }
    Tags.of(fargateService.loadBalancer).add("service", `${service}-${env}`);
  }

  private createWorkerService({
    name,
    env,
    worker,
    cluster,
    image,
    executionRole,
    securityGroups,
    subnets
  }: WorkerServiceProps) {
    const recommendation = RIGHTSIZE_RECOMMENDATIONS[name]?.[env];
    const taskDefinition = new FargateTaskDefinition(this, `terramatch-${name}-${env}-task`, {
      family: `terramatch-${name}-${env}`,
      cpu: recommendation?.cpu ?? 256,
      memoryLimitMiB: recommendation?.memoryLimitMiB ?? 512,
      executionRole
    });
    taskDefinition.addContainer(`terramatch-${name}-${env}`, {
      containerName: `terramatch-${name}-${env}`,
      image,
      environment: { WORKER: worker },
      logging: LogDriver.awsLogs({
        logGroup: LogGroup.fromLogGroupName(this, `${name}-${env}`, `ecs/${name}-${env}`),
        streamPrefix: `${name}-${env}`
      }),
      // With no load balancer, ECS uses the container health check to replace an unhealthy task and to
      // decide whether a deployment succeeded. The app still serves /health on port 80.
      healthCheck: {
        command: ["CMD-SHELL", "wget -q -O /dev/null http://localhost/health || exit 1"],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        startPeriod: Duration.seconds(60),
        retries: 3
      }
    });

    new FargateService(this, `terramatch-${name}-${env}`, {
      serviceName: `terramatch-${name}-${env}`,
      cluster,
      taskDefinition,
      desiredCount: 1,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      enableExecuteCommand: true,
      securityGroups,
      vpcSubnets: { subnets },
      assignPublicIp: false,
      circuitBreaker: { enable: true, rollback: true }
    });
  }
}
