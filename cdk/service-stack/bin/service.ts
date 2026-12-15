#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { ServiceStack } from "../lib/service-stack";
import { upperFirst, camelCase } from "lodash";

const app = new cdk.App();
// A worker deployment (TM_WORKER) gets its own stack, e.g. EntityServiceScheduledExportsStack-prod
const name = [process.env.TM_SERVICE, process.env.TM_WORKER].filter(part => part != null).join("-");
const id = `${upperFirst(camelCase(name))}Stack-${process.env.TM_ENV}`;
new ServiceStack(app, id, {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION }
});
