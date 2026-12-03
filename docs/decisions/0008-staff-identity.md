# 0008. Staff identity

## Decision

Staff sign in with Firebase Authentication through Google or email and password.
Any verified address can request access; an approver must activate each
account. Server-side capabilities govern every protected operation. Staff
identity stays separate from any public member identity: staff code does not
import member identity types or copy member tokens or records into editorial
content.

## Why

Staff and readers have different audiences, lifetimes and authorization rules.
Mixing them would let a reader credential reach an editorial operation or put
private membership data into published content. A CI guard keeps member
vocabulary out of staff code so the boundary holds before a member system
exists.

## Options considered

- Restricting sign-in to one Workspace domain. Not chosen: any verified address
  may request access, and approval gates every account.
