import { EditorActionMenu } from "./EditorActionMenu";
import { RotateCcw } from "lucide-react";
import { Button } from "../../components/ui";

/** Keeps a valid upstream withdrawal secondary to the current stage's submit. */
export function EditorSubmissionCancelAction({
  label,
  secondary,
  disabled,
  onCancel,
}: {
  label: string;
  secondary: boolean;
  disabled: boolean;
  onCancel: () => void;
}) {
  const cancelButton = (
    <Button
      size="sm"
      variant="secondary"
      leadingIcon={<RotateCcw size={15} />}
      disabled={disabled}
      onClick={() => {
        onCancel();
      }}
    >
      {label}
    </Button>
  );
  if (!secondary) return cancelButton;

  return <EditorActionMenu label="更多操作">{cancelButton}</EditorActionMenu>;
}
