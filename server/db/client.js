import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceInUseException,
  ResourceNotFoundException,
  TagResourceCommand,
} from '@aws-sdk/client-dynamodb';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

/**
 * Creates a DynamoDBClient and DynamoDBDocumentClient configured for either
 * local DynamoDB emulator or AWS Amplify Gen 3 runtime.
 */
export function createDynamoClients(config) {
  const clientConfig = {
    region: config.region,
    maxAttempts: 5,
  };

  if (config.dynamodbEndpoint) {
    clientConfig.endpoint = config.dynamodbEndpoint;
    clientConfig.credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'flooropslocal',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'flooropslocal',
    };
  } else {
    clientConfig.credentials = fromNodeProviderChain();
  }

  const rawClient = new DynamoDBClient(clientConfig);
  const docClient = DynamoDBDocumentClient.from(rawClient, {
    marshallOptions: {
      removeUndefinedValues: true,
      convertEmptyValues: false,
    },
  });

  return { rawClient, docClient };
}

/**
 * Ensures DynamoDB tables exist in the local emulator with FloorOps tags.
 * In AWS production/preview, tables are pre-provisioned with least-privilege IAM.
 */
export async function ensureLocalTables(rawClient, config) {
  if (!config.dynamodbEndpoint) {
    return;
  }

  const definitions = [
    {
      TableName: config.tablesTable,
      AttributeDefinitions: [{ AttributeName: 'tableId', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'tableId', KeyType: 'HASH' }],
      BillingMode: 'PAY_PER_REQUEST',
    },
    {
      TableName: config.reservationsTable,
      AttributeDefinitions: [
        { AttributeName: 'reservationId', AttributeType: 'S' },
        { AttributeName: 'slotKey', AttributeType: 'S' },
      ],
      KeySchema: [{ AttributeName: 'reservationId', KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'slot-index',
          KeySchema: [{ AttributeName: 'slotKey', KeyType: 'HASH' }],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    },
    {
      TableName: config.stateTable,
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      BillingMode: 'PAY_PER_REQUEST',
    },
  ];

  for (const def of definitions) {
    const exists = await tableExists(rawClient, def.TableName);
    if (exists) {
      continue;
    }

    try {
      const created = await rawClient.send(
        new CreateTableCommand({
          ...def,
          Tags: [
            { Key: 'Application', Value: config.appName },
            { Key: 'ManagedBy', Value: 'FloorOps' },
          ],
        }),
      );
      if (created.TableDescription?.TableArn) {
        await rawClient
          .send(
            new TagResourceCommand({
              ResourceArn: created.TableDescription.TableArn,
              Tags: [{ Key: 'Application', Value: config.appName }],
            }),
          )
          .catch(() => {});
      }
    } catch (err) {
      if (!(err instanceof ResourceInUseException)) {
        throw err;
      }
    }
  }
}

async function tableExists(rawClient, tableName) {
  try {
    await rawClient.send(new DescribeTableCommand({ TableName: tableName }));
    return true;
  } catch (err) {
    if (err instanceof ResourceNotFoundException || err?.name === 'ResourceNotFoundException') {
      return false;
    }
    throw err;
  }
}
