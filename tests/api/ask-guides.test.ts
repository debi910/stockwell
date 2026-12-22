// Ask Stockwell's setup guides: the steps are always the written ones (never the AI's), they are found even without
// the AI, each points to a screen that exists, and a Billing operator is told who does the Owner's steps.
import { describe, expect, it } from 'vitest';
import { answer, offline, screenFor, type AskDeps } from '../../src/cloud/ask';
import { EMAIL_ALERTS, findGuide, GUIDES, GUIDE_MENU } from '../../src/cloud/askGuides';

const deps = (said: string, role: AskDeps['role'] = 'owner'): AskDeps => ({
  role, today: '2026-12-22', company: 'Samal Distributors',
  get: async () => { throw new Error('a guide reads nothing from the books'); },
  model: async () => said,
});

describe('Ask Stockwell setup guides', () => {
  it('has each guide whole, with a screen that exists', () => {
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length);
    for (const g of GUIDES) {
      expect(g.steps.length).toBeGreaterThanOrEqual(3);
      if (g.screen) expect(screenFor(g.screen, 'owner'), `${g.id} → ${g.screen}`).not.toBeNull();
    }
    // The menu the AI picks from stays short: it goes with every question.
    expect(GUIDE_MENU.length).toBeLessThan(900);
  });

  it('shows the written steps when the AI picks a guide, whatever else it says', async () => {
    const r = await answer('how do i connect the office computer', [], deps('{"do":"setup","guide":"office_pc"}'));
    expect(r.text).toMatch(/^Link the office PC \(Windows app\):\n1\. In Stockwell on the web/);
    expect(r.text).toContain('"Use Stockwell Cloud", then "I have an 8-digit code instead"');
    expect(r.open?.[0].screen).toBe('backup');
    // An id the AI made up falls back to the words of the question.
    const made = await answer('how to file gstr1', [], deps('{"do":"setup","guide":"gst_filing_v2"}'));
    expect(made.text).toMatch(/^File GSTR-1 and GSTR-3B:/);
  });

  it('finds the guide from the question alone, when the AI is off or used up', () => {
    const cases: [string, string][] = [
      ['I forgot my password', 'login'],
      ['password bhul gaya', 'login'],
      ['how to add a new user for my staff', 'users'],
      ['set up google drive backup', 'backup'],
      ['install the windows app on the office pc', 'office_pc'],
      ['internet is down, how do I bill', 'offline'],
      ['move my data from tally', 'tally'],
      ['where do I put the GSTIN and bank details', 'company'],
      ['send payment reminder on whatsapp', 'whatsapp'],
      ['how do I file GSTR-3B', 'gst'],
      ['turn on two-step login', 'two_step'],
      ['enter opening stock', 'masters'],
      ['create a second company', 'new_company'],
    ];
    if (EMAIL_ALERTS) cases.push(['how do I set up email reminders with gmail', 'email']);
    else expect(GUIDES.some((g) => g.id === 'email')).toBe(false);
    for (const [q, id] of cases) expect(findGuide(q)?.id, q).toBe(id);
    expect(findGuide('how much does ramesh owe')).toBeNull();
    expect(offline('I forgot my password', 'operator').text).toMatch(/^Open Stockwell and log in:/);
  });

  it('tells a Billing operator who does an Owner\'s step, and never offers them the Owner\'s screen', async () => {
    const r = await answer('add a user', [], deps('{"do":"setup","guide":"users"}', 'operator'));
    expect(r.text).toMatch(/This is done by an Owner or Manager: ask one of them\.$/);
    expect(r.open).toBeUndefined();
  });
});
