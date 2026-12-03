import { api } from './api';
import { MonthlyCostPerson, MonthlyCostRow, MyMonthlyCost } from '../types';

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
  }
};
