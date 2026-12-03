# 0016. Transcript indexing scope

## Decision

Public site search never indexes transcript bodies. The catalog models a
transcript as a URL reference, so no transcript text reaches the built pages.
Staff video search indexes transcript chunks only for assets whose transcript
processing has run, and that processing is off by default.

## Why

Public search covers editorial pages and video metadata. Modeling transcripts
as links makes the exclusion structural rather than a filter that can be
forgotten. The risk is that the model grows an inline body field or a component
renders the transcript file; a source guard fails the build if either happens.

## Options considered

- Index transcripts in public search. Not chosen: the launch search corpus is
  editorial pages and video metadata; link the transcript instead.
