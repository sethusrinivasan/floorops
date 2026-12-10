#!/usr/bin/env bash
set -euo pipefail

# List all AWS resources created for FloorOps across Amplify Gen 3, DynamoDB,
# IAM (roles & GitHub OIDC provider), CloudWatch Logs, and tagged resources.
# Usage:
#   ./list-aws-resources.sh
#   ./list-aws-resources.sh --region us-east-2 --app floorops

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-2}}"
APP_NAME="floorops"
TABLE_PREFIX="floorops-"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --region)
      REGION="${2:?Missing value for --region}"
      shift 2
      ;;
    --app)
      APP_NAME="${2:?Missing value for --app}"
      shift 2
      ;;
    -h|--help)
      echo "Usage: ./list-aws-resources.sh [--region <aws-region>] [--app <amplify-app-name>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "AWS credentials are missing or expired. Run 'aws login' first." >&2
  exit 1
fi

ACCOUNT_ID="$(aws sts get-caller-identity --query 'Account' --output text)"
echo "FloorOps AWS Resources (Account: $ACCOUNT_ID | Region: $REGION | App: $APP_NAME)"
echo "==========================================================================="

echo ""
echo "[1] Amplify Gen 3 App & Environments"
if aws amplifygen3 app get --app "$APP_NAME" --region "$REGION" --output json >/dev/null 2>&1; then
  aws amplifygen3 app get --app "$APP_NAME" --region "$REGION" \
    --query '{AppName:App.AppName,AppArn:App.AppArn,Firewall:Security.Firewall,Environments:Environments}' \
    --output table
  aws amplifygen3 env list --app "$APP_NAME" --region "$REGION"
else
  echo "  (No Amplify Gen 3 app named '$APP_NAME' found in $REGION)"
fi

echo ""
echo "[2] Amplify Gen 3 Integrations & Environment Variables"
aws amplifygen3 integration get --name "${APP_NAME}_dynamodb" --region "$REGION" \
  --query '{IntegrationName:IntegrationName,IntegrationArn:IntegrationArn,Type:IntegrationTypeId,TargetArn:ResourceConfiguration.Custom.ResourceArn,Connections:Connections[].EnvironmentArn}' \
  --output json 2>/dev/null || echo "  (No integration '${APP_NAME}_dynamodb' found)"
for env in preview production; do
  echo "  -- Env vars ($env):"
  aws amplifygen3 var list --app "$APP_NAME" --env "$env" --region "$REGION" 2>/dev/null || echo "     (none or env not found)"
done

echo ""
echo "[3] DynamoDB Tables (${TABLE_PREFIX}*)"
TABLES="$(aws dynamodb list-tables --region "$REGION" --query "TableNames[?starts_with(@, \`$TABLE_PREFIX\`)]" --output text)"
if [[ -n "$TABLES" ]]; then
  for tbl in $TABLES; do
    aws dynamodb describe-table --table-name "$tbl" --region "$REGION" \
      --query 'Table.{TableName:TableName,TableArn:TableArn,Status:TableStatus,BillingMode:BillingModeSummary.BillingMode,ItemCount:ItemCount}' \
      --output json
  done
else
  echo "  (No DynamoDB tables matching '${TABLE_PREFIX}*' found)"
fi

echo ""
echo "[4] IAM Roles & GitHub OIDC Provider (Global)"
aws iam list-roles \
  --query "Roles[?contains(RoleName, \`$APP_NAME\`)].{RoleName:RoleName,Arn:Arn,CreateDate:CreateDate}" \
  --output table
aws iam list-open-id-connect-providers \
  --query 'OpenIDConnectProviderList[?contains(Arn, `token.actions.githubusercontent.com`)].Arn' \
  --output table

echo ""
echo "[5] CloudWatch Log Groups (/aws/amplifygen3/$APP_NAME*)"
aws logs describe-log-groups \
  --log-group-name-prefix "/aws/amplifygen3/$APP_NAME" \
  --region "$REGION" \
  --query 'logGroups[].{LogGroupName:logGroupName,Arn:arn,StoredBytes:storedBytes}' \
  --output table

echo ""
echo "[6] Tagged Resources (Application=FloorOps in $REGION)"
aws resourcegroupstaggingapi get-resources \
  --tag-filters Key=Application,Values=FloorOps \
  --region "$REGION" \
  --query 'ResourceTagMappingList[].{ResourceARN:ResourceARN,Tags:Tags}' \
  --output json
