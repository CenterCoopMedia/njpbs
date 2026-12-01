# 0009. Resource budgets

## Decision

Prefer static output, bounded operations, caching and services with
predictable cost. Source must not call metered AI APIs. Paid services, such as
the publisher containers, run only behind explicit configuration and have their
usage tracked against a review threshold.

## Why

The project runs on a fixed budget. A cost that grows with traffic or editing
activity must be visible before it becomes a bill.

## Options considered

- Metered AI APIs for editorial features. Not chosen: a CI scan refuses their
  hosts in source.
