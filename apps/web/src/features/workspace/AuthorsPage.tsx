import { useState } from "react";
import { AuthorDirectory } from "./AuthorDirectory";
import { useAccount } from "../account/account-context";
import { queryClient } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import { PermissionGate } from "./WorkspaceShared";
import { AuthorCreateDialog } from "./AuthorCreateDialog";

export function AuthorsPage() {
  const user = useAccount();
  const action = useAction();
  const [showCreate, setShowCreate] = useState(false);
  return (
    <PermissionGate permission="authors:read">
      <SectionHeading title="授权作者" />
      <Feedback error={action.error} success={action.success} />
      <AuthorDirectory
        onCreate={
          user.permissions.includes("authors:manage")
            ? () => setShowCreate(true)
            : undefined
        }
      />
      {showCreate && (
        <AuthorCreateDialog
          onClose={() => setShowCreate(false)}
          onCompleted={async (message) => {
            await queryClient.invalidateQueries({ queryKey: ["authors"] });
            setShowCreate(false);
            action.setSuccess(message);
          }}
        />
      )}
    </PermissionGate>
  );
}
