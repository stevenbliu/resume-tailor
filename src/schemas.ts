import { z } from "zod";

export const SplitSchema = z.object({
  profile: z
    .object({
      name: z.string(),
      email: z.string(),
      phone: z.string(),
      location: z.string(),
      headline: z.string(),
      links: z.array(z.string()),
      skills: z.array(z.string()),
    })
    .partial(),
  roles: z.array(
    z.object({
      kind: z.enum(["job", "project", "education", "other"]),
      title: z.string(),
      org: z.string(),
      location: z.string(),
      start: z.string(),
      end: z.string(),
      bullets: z.array(z.object({ text: z.string(), skills: z.array(z.string()) })),
    }),
  ),
});
export type SplitResult = z.infer<typeof SplitSchema>;

export const ExtractSchema = z.object({
  company: z.string(),
  title: z.string(),
  requirements: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        kind: z.enum(["must", "nice"]),
        keywords: z.array(z.string()),
      }),
    )
    .min(1),
});
export type ExtractResult = z.infer<typeof ExtractSchema>;

// Field order matters: models write fields in schema order and sometimes stop early,
// so the short fields come before the long paragraphs array.
export const LetterSchema = z.object({
  greeting: z.string().default("Dear Hiring Manager,"),
  closing: z.string().default("Sincerely,"),
  paragraphs: z
    .array(z.object({ text: z.string(), source_ids: z.array(z.string()).default([]) }))
    .min(1)
    .max(6),
});

export const CritiqueSchema = z.object({
  issues: z
    .array(z.object({ source_id: z.string().default(""), problem: z.string(), fix: z.string() }))
    .max(8),
});

export const TailorSchema = z.object({
  summary: z.string(),
  sections: z.array(
    z.object({
      role_id: z.string(),
      bullets: z.array(z.object({ source_id: z.string(), text: z.string(), covers: z.array(z.string()) })),
    }),
  ),
  skills: z.array(z.string()),
  gaps: z.array(z.object({ requirement_id: z.string(), reason: z.string() })),
});
