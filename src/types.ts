export type RoleKind = "job" | "project" | "education" | "other";

export interface Profile {
  name: string;
  email: string;
  phone: string;
  location: string;
  links: string[];
  headline: string;
  skills: string[];
}

export interface Role {
  id: string;
  kind: RoleKind;
  title: string;
  org: string;
  location: string;
  start: string;
  end: string;
  summary: string;
  sort: number;
}

export interface Bullet {
  id: string;
  role_id: string;
  text: string;
  skills: string[];
  embedding?: Float32Array | null;
  embed_model?: string | null;
}

export interface Requirement {
  id: string;
  text: string;
  kind: "must" | "nice";
  keywords: string[];
}

export interface Job {
  id: string;
  company: string;
  title: string;
  url: string;
  posting: string;
  requirements: Requirement[];
  status: string;
  notes: string;
  /** My own words on why I want this job; the only source for "why you" in cover letters. */
  motivation: string;
  /** Pasted or fetched text about the company (untrusted, third-party); letters may cite it as "company". */
  company_info?: string;
  company_url?: string;
  /** Outcome tracking (D26): what I actually sent, recorded when the job first moves to "applied". */
  sent_resume_id?: string | null;
  sent_letter_id?: string | null;
  applied_at?: string | null;
  created_at?: string;
}

export interface TailoredBullet {
  source_id: string;
  text: string;
  covers: string[];
}

export interface TailoredResume {
  summary: string;
  sections: { role_id: string; bullets: TailoredBullet[] }[];
  skills: string[];
  gaps: { requirement_id: string; reason: string }[];
}

export interface CoverLetter {
  greeting: string;
  paragraphs: { text: string; source_ids: string[] }[];
  closing: string;
}

export interface Flag {
  level: "error" | "warn" | "info";
  code: string;
  message: string;
  source_id?: string;
}

export interface Usage {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  neurons: number;
}

export const emptyUsage = (): Usage => ({ calls: 0, prompt_tokens: 0, completion_tokens: 0, neurons: 0 });

export function addUsage(a: Usage, b: Partial<Usage>): Usage {
  return {
    calls: a.calls + (b.calls ?? 0),
    prompt_tokens: a.prompt_tokens + (b.prompt_tokens ?? 0),
    completion_tokens: a.completion_tokens + (b.completion_tokens ?? 0),
    neurons: a.neurons + (b.neurons ?? 0),
  };
}
