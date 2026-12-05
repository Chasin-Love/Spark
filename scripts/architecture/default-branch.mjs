export function selectDefaultBranchRef({ originHead, hasCommit }) {
  // Bug cause: a new branch's first push has no remote SHA; falling straight back to origin/main
  // would miscount historical differences not yet merged from staging into main as this branch's changes and wrongly widen the architecture-check scope.
  return ["origin/staging", originHead, "origin/main", "origin/master", "main", "master"].find(
    (candidate) => candidate && hasCommit(candidate),
  );
}
