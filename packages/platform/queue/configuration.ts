export type QueueTransportDefinition = Readonly<{
  key: string;
  maxDeliveryAttempts: number;
  deadLetterQueue?: string;
}>;
