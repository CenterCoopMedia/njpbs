export interface CmsPublicationJournalJob {
  queueId: string;
  buildBatchId: string;
  commitSha: string;
  claimToken: string;
  createdAt: string;
}

interface JournalReservation {
  queueId: string;
  buildBatchId: string;
  commitSha: string;
}

interface JournalClearRequest {
  queueId: string;
  claimToken: string;
}

export interface CmsPublicationTokenJournal {
  journalPath: string;
  read(): Promise<CmsPublicationJournalJob | null>;
  reserve(input: JournalReservation): Promise<{
    idempotent: boolean;
    job: CmsPublicationJournalJob;
  }>;
  clear(input: JournalClearRequest): Promise<{ idempotent: boolean }>;
}

export class CmsPublicationTokenJournalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CmsPublicationTokenJournalError";
  }
}
