export type EpubValidationIssue = {
  severity: "fatal" | "error" | "warning" | "usage" | "info";
  message: string;
  location?: string;
};

export type EpubValidationResult = {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: EpubValidationIssue[];
  /** Short human summary. */
  summary: string;
};
