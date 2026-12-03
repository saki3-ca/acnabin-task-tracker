import { api } from './api';
import { MonthlyCostForm, MonthlyCostPerson, MonthlyCostRequest, MonthlyCostRow, MyMonthlyCost } from '../types';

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

  /** Admin: make a shared link for staff who left. Returns the secret token (shown once). */
  async createForm(fyStart: number, days: number): Promise<string> {
    return api.callBackend<string>('monthlyCostFormCreate', { fyStart, days });
  },

  async closeForm(id: string): Promise<void> {
    await api.callBackend('monthlyCostFormClose', { id });
  },

  /** Admin: shared links and every entry sent through them. */
  async requests(): Promise<{ forms: MonthlyCostForm[]; requests: MonthlyCostRequest[] }> {
    return api.callBackend('monthlyCostRequests', {});
  },

  /** Admin: approve (saves the months into the data) or reject one entry. */
  async review(id: string, approve: boolean, empId: string, name: string, note: string): Promise<void> {
    await api.callBackend('monthlyCostRequestReview', { id, approve, empId, name, note });
  },

  /** Admin: delete one person's saved month (person = the review list's userId). */
  async remove(person: string, month: string): Promise<void> {
    await api.callBackend('monthlyCostDelete', { person, month });
  }
};

/** The full address to send: the portal with ?cost_link=... */
export const monthlyCostLinkUrl = (token: string): string => {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('cost_link', token);
  return url.toString();
};
