import { firstServiceOrigin } from "./first-service-origin";

export const SERVICE_ORIGIN = firstServiceOrigin(import.meta.env?.SERVICE_ORIGINS);
