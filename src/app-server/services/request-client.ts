import type { AppServerClient } from "../connection/client";

export type AppServerRequestClient = Pick<AppServerClient, "request">;
