/**
 * Say It — curated patient-advocacy question bank.
 *
 * "Say It Before You Go In": sentences a patient (or caregiver) can practise
 * saying out loud before a clinic or hospital visit. Communication prompts
 * only — no diagnosis, treatment advice, or medical claims.
 */
import type { QuestionCategoryInfo, QuestionTemplate } from '../src/types/sayIt';

export const QUESTION_CATEGORIES: QuestionCategoryInfo[] = [
  {
    id: 'medication-safety',
    label: 'Medication safety',
    description: 'Ask why a medicine was chosen, how to take it, and what to watch for.',
  },
  {
    id: 'diagnosis-clarity',
    label: 'Understanding the explanation',
    description: 'Ask what else could explain things, which tests were done, and what to watch for at home.',
  },
  {
    id: 'second-opinion',
    label: 'Second opinion and time to decide',
    description: 'Ask for time, records, and another view without feeling rushed.',
  },
  {
    id: 'loved-one-advocacy',
    label: 'Speaking up for a loved one',
    description: 'Ask who is in charge of care and what the plan is, in plain language.',
  },
];

export const QUESTION_BANK: QuestionTemplate[] = [
  // medication-safety
  {
    id: 'med-01',
    category: 'medication-safety',
    title: 'Why this medicine?',
    prompt: 'Can you tell me why you chose this medicine for me, and what it is meant to do?',
    whyItMatters: 'Hearing the reason in plain words helps you understand the plan and ask follow-ups.',
    defaultHardest: false,
  },
  {
    id: 'med-02',
    category: 'medication-safety',
    title: 'Dose and stop-now side effects',
    prompt: 'What is the exact dose, how often do I take it, and which side effects mean I should stop and call you?',
    whyItMatters: 'Getting the dose and the warning signs said clearly, and written down, avoids guessing later.',
    defaultHardest: true,
  },
  {
    id: 'med-03',
    category: 'medication-safety',
    title: 'Interactions',
    prompt: 'Does this interact with anything else I take, including over-the-counter medicines or supplements?',
    whyItMatters: 'Your full list of medicines is easy to forget to mention unless you ask directly.',
    defaultHardest: false,
  },
  {
    id: 'med-04',
    category: 'medication-safety',
    title: 'In writing',
    prompt: 'Could you write down the name of this medicine and the reason I am taking it, so I have it at home?',
    whyItMatters: 'A written note is easier to share with family, pharmacists, and other clinicians.',
    defaultHardest: false,
  },

  // diagnosis-clarity
  {
    id: 'dx-01',
    category: 'diagnosis-clarity',
    title: 'What else could it be?',
    prompt: 'What else could be causing these symptoms, and how did we rule those out?',
    whyItMatters: 'Asking about alternatives opens a conversation about what was considered.',
    defaultHardest: true,
  },
  {
    id: 'dx-02',
    category: 'diagnosis-clarity',
    title: 'Which tests?',
    prompt: 'Which tests were done or are planned, and when will I get the results?',
    whyItMatters: 'Knowing the next steps and timing helps you follow up instead of waiting in the dark.',
    defaultHardest: false,
  },
  {
    id: 'dx-03',
    category: 'diagnosis-clarity',
    title: 'Warning signs',
    prompt: 'What warning signs should make me seek urgent care or go to the emergency department?',
    whyItMatters: 'Having the warning signs in your own notes means you do not have to remember them under stress.',
    defaultHardest: true,
  },
  {
    id: 'dx-04',
    category: 'diagnosis-clarity',
    title: 'If the plan is not working',
    prompt: 'How will we know if this plan is not working, and who should I contact if that happens?',
    whyItMatters: 'Agreeing on a check-in point and a contact gives you a clear next step.',
    defaultHardest: false,
  },

  // second-opinion
  {
    id: 'so-01',
    category: 'second-opinion',
    title: 'Time before starting',
    prompt: 'Before I start this treatment, can I have some time to think it over and ask more questions?',
    whyItMatters: 'Asking for time is reasonable, and saying it out loud beforehand makes it easier in the moment.',
    defaultHardest: true,
  },
  {
    id: 'so-02',
    category: 'second-opinion',
    title: 'Second opinion and copies',
    prompt: 'I would like a second opinion. Can I get copies of my notes and lab results today?',
    whyItMatters: 'Having your records in hand makes a second opinion faster and easier to arrange.',
    defaultHardest: true,
  },
  {
    id: 'so-03',
    category: 'second-opinion',
    title: 'Feeling rushed',
    prompt: 'I feel like we are moving quickly. Could we slow down and go over my options once more?',
    whyItMatters: 'A respectful request to slow down helps you leave with answers instead of doubts.',
    defaultHardest: false,
  },
  {
    id: 'so-04',
    category: 'second-opinion',
    title: 'Other options',
    prompt: 'What are the other options, including waiting or doing nothing for now, and what would each involve?',
    whyItMatters: 'Hearing every option laid out helps you take part in the decision.',
    defaultHardest: false,
  },

  // loved-one-advocacy
  {
    id: 'lo-01',
    category: 'loved-one-advocacy',
    title: 'Who is reviewing the chart?',
    prompt: 'Who is reviewing my family member\'s chart today, and who is in charge of their care?',
    whyItMatters: 'Knowing who is responsible makes it easier to get consistent answers.',
    defaultHardest: false,
  },
  {
    id: 'lo-02',
    category: 'loved-one-advocacy',
    title: '24-hour plan in plain language',
    prompt: 'Can you explain the care plan for the next 24 hours in plain language?',
    whyItMatters: 'Plain-language explanations are easier to remember and pass on to other relatives.',
    defaultHardest: true,
  },
  {
    id: 'lo-03',
    category: 'loved-one-advocacy',
    title: 'Changes since yesterday',
    prompt: 'What has changed since yesterday, and is there anything I should tell the next shift?',
    whyItMatters: 'Caregivers often notice changes; asking keeps everyone on the same page.',
    defaultHardest: false,
  },
  {
    id: 'lo-04',
    category: 'loved-one-advocacy',
    title: 'How to reach the team',
    prompt: 'If I have questions after I leave, who do I call, and when is the best time to reach them?',
    whyItMatters: 'Leaving with a name and a number means you are not stuck wondering who to ask.',
    defaultHardest: false,
  },
];

export function getQuestionBank(): { categories: QuestionCategoryInfo[]; questions: QuestionTemplate[] } {
  return {
    categories: QUESTION_CATEGORIES.map((c) => ({ ...c })),
    questions: QUESTION_BANK.map((q) => ({ ...q })),
  };
}

export function findTemplate(id: string): QuestionTemplate | undefined {
  return QUESTION_BANK.find((q) => q.id === id);
}
