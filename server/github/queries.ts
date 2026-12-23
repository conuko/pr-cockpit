// GraphQL documents. Kept in one place so their cost can be tuned together.

const ACTOR = `login avatarUrl __typename`;

export const PR_LIST_FIELDS = `
  id number title url isDraft state createdAt updatedAt mergedAt closedAt
  headRefName baseRefName headRefOid baseRefOid isCrossRepository
  additions deletions changedFiles
  reviewDecision mergeable mergeStateStatus
  totalCommentsCount
  authorAssociation
  author { ${ACTOR} }
  labels(first: 10) { nodes { name color } }
  reviewRequests(first: 20) {
    nodes {
      requestedReviewer {
        __typename
        ... on User { login avatarUrl }
        ... on Bot { login avatarUrl }
        ... on Team { slug name organization { login } }
      }
    }
  }
  reviews(last: 60) {
    nodes {
      id state submittedAt body
      author { ${ACTOR} }
      commit { oid }
    }
  }
  reviewThreads(first: 100) {
    totalCount
    nodes {
      id isResolved isOutdated path
      first: comments(first: 1) { nodes { state author { login } body createdAt pullRequestReview { id } } }
      last: comments(last: 3) { totalCount nodes { state author { login } createdAt } }
    }
  }
  commits(last: 100) {
    totalCount
    nodes { commit { oid committedDate parents(first: 0) { totalCount } } }
  }
  headCommit: commits(last: 1) {
    nodes {
      commit {
        oid
        statusCheckRollup {
          state
          contexts(first: 0) {
            totalCount
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
          }
        }
      }
    }
  }
  timelineItems(last: 40, itemTypes: [REVIEW_REQUESTED_EVENT, HEAD_REF_FORCE_PUSHED_EVENT]) {
    nodes {
      __typename
      ... on ReviewRequestedEvent {
        createdAt
        requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } }
      }
      ... on HeadRefForcePushedEvent { createdAt }
    }
  }
`;

export const VIEWER_QUERY = `
query Viewer {
  viewer { login avatarUrl }
  rateLimit { remaining limit resetAt }
}`;

export const VIEWER_TEAMS_QUERY = `
query ViewerTeams($login: String!) {
  viewer {
    organizations(first: 50) {
      nodes { login teams(first: 100, userLogins: [$login]) { nodes { slug } } }
    }
  }
}`;

// Cheap change detection: one point per call.
export const OPEN_FINGERPRINT_QUERY = `
query OpenFingerprint($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage }
      nodes {
        number updatedAt headRefOid mergeable reviewDecision
        headCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
  rateLimit { remaining limit resetAt cost }
}`;

export const OPEN_PRS_QUERY = `
query OpenPrs($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 25, after: $cursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PR_LIST_FIELDS} }
    }
  }
  rateLimit { remaining limit resetAt cost }
}`;

export const PRS_BY_NUMBER_QUERY = (numbers: number[]) => `
query PrsByNumber($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${numbers.map((n) => `pr${n}: pullRequest(number: ${Math.trunc(n)}) { ${PR_LIST_FIELDS} }`).join('\n')}
  }
  rateLimit { remaining limit resetAt cost }
}`;

// "Involved" source: open PRs found by search across every repository the account can see.
export const INVOLVED_FINGERPRINT_QUERY = `
query InvolvedFingerprint($involves: String!, $requested: String!, $reviewed: String!) {
  involves: search(query: $involves, type: ISSUE, first: 100) { nodes { ...InvolvedFp } }
  requested: search(query: $requested, type: ISSUE, first: 100) { nodes { ...InvolvedFp } }
  reviewed: search(query: $reviewed, type: ISSUE, first: 100) { nodes { ...InvolvedFp } }
  rateLimit { remaining limit resetAt cost }
}
fragment InvolvedFp on PullRequest {
  id number updatedAt headRefOid mergeable reviewDecision state
  repository { nameWithOwner }
  headCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

export const PRS_BY_ID_QUERY = `
query PrsById($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest { repository { nameWithOwner } ${PR_LIST_FIELDS} }
  }
  rateLimit { remaining limit resetAt cost }
}`;

const CLOSED_FIELDS = `
  id number title url isDraft state createdAt updatedAt mergedAt closedAt
  headRefName baseRefName headRefOid isCrossRepository
  additions deletions changedFiles reviewDecision totalCommentsCount
  repository { nameWithOwner }
  author { ${ACTOR} }
  labels(first: 6) { nodes { name color } }
  latestOpinionatedReviews(first: 10) { nodes { state author { ${ACTOR} } } }
`;

export const RECENT_CLOSED_QUERY = `
query RecentClosed($q: String!) {
  search(query: $q, type: ISSUE, first: 40) {
    nodes { ... on PullRequest { ${CLOSED_FIELDS} } }
  }
  rateLimit { remaining limit resetAt cost }
}`;

// Older merged and closed PRs, loaded page by page on request. Each edge has its own cursor, so a
// page can stop anywhere in a batch.
export const REPO_HISTORY_QUERY = `
query RepoHistory($owner: String!, $name: String!, $states: [PullRequestState!], $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: $states, first: 25, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage }
      edges { cursor node { ${CLOSED_FIELDS} } }
    }
  }
  rateLimit { remaining limit resetAt cost }
}`;

export const SEARCH_HISTORY_QUERY = `
query SearchHistory($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    pageInfo { hasNextPage }
    edges { cursor node { ... on PullRequest { ${CLOSED_FIELDS} } } }
  }
  rateLimit { remaining limit resetAt cost }
}`;

const TIMELINE_TYPES = `        ISSUE_COMMENT, PULL_REQUEST_REVIEW, PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT,
        REVIEW_REQUESTED_EVENT, REVIEW_REQUEST_REMOVED_EVENT, MERGED_EVENT, CLOSED_EVENT, REOPENED_EVENT,
        READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, REVIEW_DISMISSED_EVENT, BASE_REF_CHANGED_EVENT
      `;

const TIMELINE_NODES = `
        nodes {
          __typename
          ... on IssueComment { id body bodyHTML createdAt url viewerCanUpdate author { ${ACTOR} } }
          ... on PullRequestReview {
            id state body bodyHTML submittedAt createdAt url viewerCanUpdate author { ${ACTOR} } commit { oid }
            comments(first: 1) { nodes { body } }
          }
          ... on PullRequestCommit { id commit { oid messageHeadline committedDate author { name user { login } } parents(first: 0) { totalCount } } }
          ... on HeadRefForcePushedEvent { id createdAt actor { login } beforeCommit { oid } afterCommit { oid } }
          ... on ReviewRequestedEvent { id createdAt actor { login } requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } } }
          ... on ReviewRequestRemovedEvent { id createdAt actor { login } requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } } }
          ... on MergedEvent { id createdAt actor { login } }
          ... on ClosedEvent { id createdAt actor { login } }
          ... on ReopenedEvent { id createdAt actor { login } }
          ... on ReadyForReviewEvent { id createdAt actor { login } }
          ... on ConvertToDraftEvent { id createdAt actor { login } }
          ... on ReviewDismissedEvent { id createdAt actor { login } }
          ... on BaseRefChangedEvent { id createdAt actor { login } previousRefName currentRefName }
        }`;

const THREAD_NODES = `        nodes {
          id isResolved isOutdated path line startLine originalLine diffSide subjectType
          viewerCanResolve viewerCanUnresolve viewerCanReply
          comments(first: 100) {
            nodes {
              id databaseId state body bodyHTML createdAt diffHunk url viewerCanUpdate
              author { ${ACTOR} }
              pullRequestReview { id }
            }
          }
        }`;

const CHECK_NODES = `                nodes {
                  __typename
                  ... on CheckRun {
                    id databaseId name status conclusion startedAt completedAt detailsUrl title
                    checkSuite { app { name slug } workflowRun { workflow { name } } }
                  }
                  ... on StatusContext { id context state description targetUrl createdAt }
                }`;

export const PR_DETAIL_QUERY = `
query PrDetail($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${PR_LIST_FIELDS}
      body bodyHTML
      closingIssuesReferences(first: 5) { nodes { number title url state } }
      files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path additions deletions changeType viewerViewedState } }
      detailThreads: reviewThreads(first: 100) {
        pageInfo { hasNextPage endCursor }
${THREAD_NODES}
      }
      allCommits: commits(last: 100) {
        nodes {
          commit {
            oid messageHeadline messageBody committedDate
            author { name user { login avatarUrl } }
            parents(first: 0) { totalCount }
            statusCheckRollup { state }
          }
        }
      }
      checksCommit: commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              state
              contexts(first: 100) {
                pageInfo { hasNextPage endCursor }
${CHECK_NODES}
              }
            }
          }
        }
      }
      timeline: timelineItems(first: 100, itemTypes: [${TIMELINE_TYPES}]) {
        pageInfo { hasNextPage endCursor }
${TIMELINE_NODES}
      }
    }
  }
  rateLimit { remaining limit resetAt cost }
}`;

export const PR_TIMELINE_PAGE_QUERY = `
query PrTimeline($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      timeline: timelineItems(first: 100, after: $cursor, itemTypes: [${TIMELINE_TYPES}]) {
        pageInfo { hasNextPage endCursor }
${TIMELINE_NODES}
      }
    }
  }
}`;

export const PR_THREADS_PAGE_QUERY = `
query PrThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      detailThreads: reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
${THREAD_NODES}
      }
    }
  }
}`;

export const PR_CHECKS_PAGE_QUERY = `
query PrChecks($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      checksCommit: commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100, after: $cursor) {
                pageInfo { hasNextPage endCursor }
${CHECK_NODES}
              }
            }
          }
        }
      }
    }
  }
}`;

export const PR_FILES_PAGE_QUERY = `
query PrFiles($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { path additions deletions changeType viewerViewedState } }
    }
  }
}`;

export const MARK_VIEWED = `mutation($id: ID!, $path: String!) { markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;
export const UNMARK_VIEWED = `mutation($id: ID!, $path: String!) { unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;
export const RESOLVE_THREAD = `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }`;
export const UNRESOLVE_THREAD = `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }`;
export const REPLY_THREAD = `mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }`;

// Editing a submitted comment: which kind it is, and its text now, decide what is sent.
export const EDITABLE_COMMENT = `query($id: ID!) { node(id: $id) { __typename ... on Comment { body viewerDidAuthor } } }`;
export const UPDATE_COMMENT_BY_TYPE: Record<string, string> = {
  IssueComment: `mutation($id: ID!, $body: String!) { result: updateIssueComment(input: { id: $id, body: $body }) { comment: issueComment { body bodyHTML } } }`,
  PullRequestReview: `mutation($id: ID!, $body: String!) { result: updatePullRequestReview(input: { pullRequestReviewId: $id, body: $body }) { comment: pullRequestReview { body bodyHTML } } }`,
  PullRequestReviewComment: `mutation($id: ID!, $body: String!) { result: updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { comment: pullRequestReviewComment { body bodyHTML } } }`,
};
