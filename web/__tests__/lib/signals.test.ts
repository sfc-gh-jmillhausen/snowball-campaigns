import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ q: vi.fn(), STATE: 'DB.SCHEMA' }));

describe('signals', () => {
  it('treats account merges as the same company, and real moves as different ones', async () => {
    const { sameCompany } = await import('@/lib/signals');
    expect(sameCompany('Northwind LLC', 'Northwind')).toBe(true);
    expect(sameCompany('Contoso HQ', 'Contoso')).toBe(true);
    expect(sameCompany('The Acme Group Inc', 'Acme')).toBe(true);
    expect(sameCompany('Fabrikam Technologies, LLC', 'Fabrikam Technologies')).toBe(true);
    expect(sameCompany('Acme', 'Globex')).toBe(false);
    expect(sameCompany('Fabrikam', 'Initech')).toBe(false);
  });

  it('counts a new title as a new role, not the same title reworded', async () => {
    const { newRole } = await import('@/lib/signals');
    expect(newRole('Manager, Business Intelligence', 'Business Intelligence Manager')).toBe(false);
    expect(newRole('Sr Data Engineer', 'Senior Data Engineer')).toBe(false);
    expect(newRole('Data Engineer', 'Sr Data Engineer')).toBe(true);
    expect(newRole('Advanced Analytics & Data Science Principal', 'Analytics Senior Director, Data Science')).toBe(true);
    expect(newRole('', 'CEO')).toBe(false);
  });

  it('calls it a promotion only when the title gets more senior', async () => {
    const { promoted } = await import('@/lib/signals');
    expect(promoted('Senior Manager, Financial Planning & Analysis', 'Director, Financial Planning & Analysis')).toBe(true);
    expect(promoted('Data Engineer', 'Lead Data Engineer')).toBe(true);
    expect(promoted('Director of Data', 'VP, Data')).toBe(true);
    expect(promoted('Senior Vice President, Global Controller', 'Senior VP, Finance & Global Controller')).toBe(false);
    expect(promoted('Global Senior Director, Retail Marketing', 'Senior Director, Global Marketing')).toBe(false);
    expect(promoted('VP Engineering', 'Director, Engineering')).toBe(false);
    expect(promoted('Assistant Vice President, Data', 'Vice President, Data')).toBe(false);
  });
});
