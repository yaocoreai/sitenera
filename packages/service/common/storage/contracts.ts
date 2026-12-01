import type { StorageUploadTicketService } from "./upload-ticket.ts";
import type {
  ObjectStorage,
  ObjectStorageCapabilities,
  StoragePutOptions,
  StorageSignedRequest,
} from "@platform/storage/contracts.ts";

export type {
  ObjectStorage,
  ObjectStorageCapabilities,
  StorageListResult,
  StorageObject,
  StoragePutOptions,
  StorageSignedRequest,
} from "@platform/storage/contracts.ts";
export { readObjectStorageCapabilities } from "@platform/storage/contracts.ts";

export interface Storage extends ObjectStorage {
  readonly uploadTickets: StorageUploadTicketService;
  capabilities(): Promise<ObjectStorageCapabilities>;
  signPut(
    key: string,
    expiresInSeconds: number,
    options?: StoragePutOptions,
  ): Promise<StorageSignedRequest>;
  signUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresInSeconds: number,
    sizeBytes?: number,
  ): Promise<StorageSignedRequest>;
  signGet(
    key: string,
    expiresInSeconds: number,
    options?: Readonly<{ contentType?: string; disposition?: string }>,
  ): Promise<StorageSignedRequest>;
}
