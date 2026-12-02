// supabase/functions/_shared/types.ts
// Shared TypeScript types across all Edge Functions

export interface Profile {
  id: string;
  full_name: string | null;
  email: string | null;
  role: 'user' | 'admin';
  company: string | null;
  created_at: string;
}

export interface NJCRatePeriod {
  id: number;
  period_label: string;
  valid_from: string;       // ISO date
  valid_to: string | null;  // ISO date, null = open-ended
  basic_rate: number;
  aggregate_day: number;
  full_aggregate: number;
  source_notes: string | null;
  is_active: boolean;
}

export interface HolidayPeriod {
  id: number;
  label: string;
  period: string;           // PostgreSQL daterange string e.g. '[2025-04-11,2025-04-25]'
  region: string;
  is_active: boolean;
  created_at: string;
}

export type RateTier = 'basic' | 'aggregate_day' | 'full_aggregate';

export interface CalculationInput {
  companyRef: string;
  careStart: string;         // ISO date
  careEnd: string;           // ISO date
  includeHolidays: boolean;
  rateTier: RateTier;
  childName?: string;
  placementType?: string;
  localAuthority?: string;
  socialWorker?: string;
  customField1?: string;
  customField2?: string;
  customField3?: string;
  customField4?: string;
  region?: string;           // defaults to 'England'
}

export interface DayRecord {
  date: string;              // ISO date
  dow: string;               // 'Mon', 'Tue', etc.
  ratePeriodId: number | null;
  ratePeriodLabel: string;
  isHoliday: boolean;
  chargeable: boolean;
  rateBasic: number;
  rateAggDay: number;
  rateFullAgg: number;
  chargedAmount: number;     // amount actually charged (0 if excluded)
}

export interface CalculationResult {
  id: string;
  totalDays: number;
  chargeableDays: number;
  holidayDays: number;
  excludedDays: number;
  totalCost: number;
  totalBasic: number;
  totalAggDay: number;
  totalFullAgg: number;
  rateTier: RateTier;
  breakdown: DayRecord[];
  calculatedAt: string;
}

export interface ApiError {
  error: string;
  code?: string;
  details?: unknown;
}
