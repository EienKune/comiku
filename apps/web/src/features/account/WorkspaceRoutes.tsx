import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { useAccount } from "./account-context";
import { LoadingState, SectionHeading } from "./forms";

const MembersPage = lazy(async () => ({
  default: (await import("./AccountsPage")).MembersPage,
}));
const ProfilePage = lazy(async () => ({
  default: (await import("./ProfilePage")).ProfilePage,
}));
const PasswordPage = lazy(async () => ({
  default: (await import("./ProfilePage")).PasswordPage,
}));
const DashboardPage = lazy(async () => ({
  default: (await import("../workspace/DashboardPage")).DashboardPage,
}));
const AuthorsPage = lazy(async () => ({
  default: (await import("../workspace/AuthorsPage")).AuthorsPage,
}));
const AuthorDetailPage = lazy(async () => ({
  default: (await import("../workspace/AuthorDetailPage")).AuthorDetailPage,
}));
const CandidatesPage = lazy(async () => ({
  default: (await import("../workspace/CandidatesPage")).CandidatesPage,
}));
const WorksPage = lazy(async () => ({
  default: (await import("../workspace/WorksPage")).WorksPage,
}));
const WorkSeriesDirectoryPage = lazy(async () => ({
  default: (await import("../workspace/WorkSeriesPages"))
    .WorkSeriesDirectoryPage,
}));
const WorkSeriesDetailPage = lazy(async () => ({
  default: (await import("../workspace/WorkSeriesPages")).WorkSeriesDetailPage,
}));
const WorkDetailPage = lazy(async () => ({
  default: (await import("../workspace/WorkDetailPage")).WorkDetailPage,
}));
const TranslationEditorPage = lazy(async () => ({
  default: (await import("../editor/TranslationEditorPage"))
    .TranslationEditorPage,
}));
const ReviewsPage = lazy(async () => ({
  default: (await import("../workspace/ReviewsPage")).ReviewsPage,
}));
const ReviewDetailPage = lazy(async () => ({
  default: (await import("../workspace/ReviewsPage")).ReviewDetailPage,
}));
const BusinessAuditPage = lazy(async () => ({
  default: (await import("../workspace/BusinessAuditPage")).BusinessAuditPage,
}));
const SystemManagementPage = lazy(async () => ({
  default: (await import("../system/SystemManagementPage"))
    .SystemManagementPage,
}));
const ContributionsPage = lazy(async () => ({
  default: (await import("../contributions/ContributionsPage"))
    .ContributionsPage,
}));

export function WorkspaceRoutes() {
  const user = useAccount();
  if (user.mustChangePassword)
    return (
      <Suspense fallback={<LoadingState />}>
        <PasswordPage />
      </Suspense>
    );
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route
          path="/"
          element={
            user.permissions.includes("dashboard:read") ? (
              <DashboardPage />
            ) : (
              <SectionHeading title="尚未分配职务">
                请联系管理员开通团队访问权限；仍可维护个人资料和密码。
              </SectionHeading>
            )
          }
        />
        <Route path="/authors" element={<AuthorsPage />} />
        <Route path="/authors/:id" element={<AuthorDetailPage />} />
        <Route path="/candidates" element={<CandidatesPage />} />
        <Route path="/works" element={<WorksPage />} />
        <Route path="/works/series" element={<WorkSeriesDirectoryPage />} />
        <Route
          path="/works/series/:seriesId"
          element={<WorkSeriesDetailPage />}
        />
        <Route path="/works/:id" element={<WorkDetailPage />} />
        <Route path="/works/:id/editor" element={<TranslationEditorPage />} />
        <Route path="/reviews" element={<ReviewsPage />} />
        <Route path="/reviews/:id" element={<ReviewDetailPage />} />
        <Route path="/audit" element={<BusinessAuditPage />} />
        <Route path="/settings/users" element={<LegacyAccountsRedirect />} />
        <Route path="/settings/system" element={<SystemManagementPage />} />
        <Route path="/settings" element={<ProfilePage />} />
        <Route path="/settings/password" element={<PasswordPage />} />
        <Route path="/members" element={<MembersPage />} />
        <Route
          path="/contributions"
          element={
            user.permissions.includes("works:read") ? (
              <ContributionsPage />
            ) : (
              <SectionHeading title="无权访问">
                当前账号没有作品访问权限。
              </SectionHeading>
            )
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

function LegacyAccountsRedirect() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", "accounts");
  return (
    <Navigate
      to={`/settings/system?${params.toString()}${location.hash}`}
      replace
    />
  );
}
