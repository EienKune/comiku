import { reviewLabels } from "./work-status";
import { FileCheck2 } from "lucide-react";
import { Link } from "react-router";
import { Badge } from "../../components/ui";
import { type WorkDetail } from "./workspace-data";

export function ReviewStageNotice({
  work,
  message,
}: {
  work: WorkDetail;
  message: string;
}) {
  if (work.reviewStatus === "normal" || !work.openReviewCaseId) return null;
  return (
    <div className="workspace-stage-review-notice" role="status">
      <div>
        <Badge tone={work.reviewStatus === "blocked" ? "danger" : "warning"}>
          {reviewLabels[work.reviewStatus]}
        </Badge>
        <p>{message}</p>
      </div>
      <Link className="account-link" to={`/reviews/${work.openReviewCaseId}`}>
        <FileCheck2 size={16} />
        查看并处理审核
      </Link>
    </div>
  );
}
