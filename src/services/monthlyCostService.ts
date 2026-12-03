import { api } from './api';
import { MonthlyCostLink, MonthlyCostPerson, MonthlyCostRow, MyMonthlyCost } from '../types';

export const monthlyCostService = {
  /** My own rows for the financial year that starts in July of fyStart. */
  async mine(fyStart: number): Promise<MyMonthlyCost> {
    return api.callBackend<MyMonthlyCost>('monthlyCostMine', { fyStart });
  },

  /** Save my rows (only the months given are changed). */
  async save(rows: Pick<MonthlyCostRow, 'month' | 'salary' | 'conveyance' | 'others' | 'othersNote'>[]): Promise<void> {
    await api.callBackend('monthlyCostSave', { rows });
  },

  /** Admin, Assistant Director and above: everyone, including the people who have not submitted. */
  async all(fyStart: number): Promise<MonthlyCostPerson[]> {
    return api.callBackend<MonthlyCostPerson[]>('monthlyCostAll', { fyStart });
  },

  /** Admin, AD and above: name and designation of a staff ID from the HR records. */
  async lookupStaff(empId: string): Promise<{ name: string; designation: string; hasAccount: boolean } | null> {
    return api.callBackend('monthlyCostLinkLookup', { empId });
  },

  /** Admin, AD and above: make a one-person link. Returns the secret token (shown once). */
  async createLink(input: { empId: string; name: string; designation: string; months: string[]; days: number }): Promise<string> {
    return api.callBackend<string>('monthlyCostLinkCreate', input);
  },

  async listLinks(): Promise<MonthlyCostLink[]> {
    return api.callBackend<MonthlyCostLink[]>('monthlyCostLinkList', {});
  },

  async revokeLink(id: string): Promise<void> {
    await api.callBackend('monthlyCostLinkRevoke', { id });
  }
};

/** The full address to send to someone who left: the portal with ?cost_link=... */
export const monthlyCostLinkUrl = (token: string): string => {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('cost_link', token);
  return url.toString();
};
