import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider, Navigate } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./features/account/api";
import { AccountLayout } from "./features/account/AccountApp";
import { LoadingState } from "./features/account/forms";
import { WorkspaceRoutes } from "./features/account/WorkspaceRoutes";
import { SiteProvider } from "./features/site/SiteProvider";
import "./styles/tokens.css";
import "./styles/global.css";
import "./features/workspace/workspace.css";

const router = createBrowserRouter([
  {
    path: "/playground/ba-themes",
    element: <Navigate to="/playground" replace />,
  },
  {
    path: "/login",
    HydrateFallback: LoadingState,
    lazy: async () => ({
      Component: (await import("./features/account/LoginPage")).LoginPage,
    }),
  },
  {
    path: "/register",
    HydrateFallback: LoadingState,
    lazy: async () => ({
      Component: (await import("./features/account/RegisterPage")).RegisterPage,
    }),
  },
  {
    element: <AccountLayout />,
    children: [{ path: "*", element: <WorkspaceRoutes /> }],
  },
  {
    path: "/playground",
    lazy: async () => ({
      Component: (await import("./playground/DesignSystemPlayground"))
        .DesignSystemPlayground,
    }),
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SiteProvider>
        <RouterProvider router={router} />
      </SiteProvider>
    </QueryClientProvider>
  </StrictMode>,
);
