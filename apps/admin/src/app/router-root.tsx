import { RouterProvider } from "react-router";

import { router } from "./router";

export default function RouterRoot() {
  return <RouterProvider router={router} />;
}
