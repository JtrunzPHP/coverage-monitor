/*
 * Coverage list for the coverage monitor.
 *
 * Only public information lives here: the ticker, the group it sits in, and
 * (where the US ticker differs or there is no SEC filer) how to find it.
 * Company names and SEC IDs are looked up from the SEC at run time, so nothing
 * here is typed from memory.
 *
 *   t      ticker as it appears in the coverage universe
 *   group  coverage group
 *   sec    ticker to look up on SEC EDGAR, if different from t
 *          (null means the company does not file with the SEC)
 *   name   only used when there is no SEC filer to take the name from
 *   note   plain-English reason for anything unusual
 */

const COVERAGE = [
  // Hospitals
  { t: 'ARDT', group: 'Hospitals' },
  { t: 'NUTX', group: 'Hospitals' },

  // Emerging payor
  { t: 'OSCR', group: 'Emerging payor' },
  { t: 'CLOV', group: 'Emerging payor' },
  { t: 'ALHC', group: 'Emerging payor' },

  // Emerging risk provider
  { t: 'EVH', group: 'Emerging risk provider' },
  { t: 'AGL', group: 'Emerging risk provider' },
  { t: 'ASTH', group: 'Emerging risk provider' },
  { t: 'PRVA', group: 'Emerging risk provider' },
  { t: 'INNV', group: 'Emerging risk provider' },
  { t: 'STLN', group: 'Emerging risk provider' },

  // Drug retail & pharmacy services
  { t: 'GRDN', group: 'Drug retail & pharmacy services' },
  { t: 'BTSG', group: 'Drug retail & pharmacy services' },

  // Distributors
  { t: 'CYRX', group: 'Distributors' },
  { t: 'MDLN', group: 'Distributors' },
  { t: 'AHCO', group: 'Distributors' },

  // Health/behavioral services
  { t: 'ACHC', group: 'Health/behavioral services' },
  { t: 'LFST', group: 'Health/behavioral services' },

  // Dialysis
  { t: 'DVA', group: 'Dialysis' },
  { t: 'FME', group: 'Dialysis', sec: 'FMS', note: 'Files with the SEC under its US ADR ticker FMS' },

  // Physician/facility management/staffing
  { t: 'AMN', group: 'Physician/facility management/staffing' },
  { t: 'USPH', group: 'Physician/facility management/staffing' },
  { t: 'LMRI', group: 'Physician/facility management/staffing' },
  { t: 'CON', group: 'Physician/facility management/staffing' },
  { t: 'RDNT', group: 'Physician/facility management/staffing' },
  { t: 'GMRS', group: 'Physician/facility management/staffing' },

  // Post acute
  { t: 'PACS', group: 'Post acute' },
  { t: 'EHC', group: 'Post acute' },
  { t: 'ENSG', group: 'Post acute' },
  { t: 'PNTG', group: 'Post acute' },
  { t: 'AVAH', group: 'Post acute' },

  // Home health
  { t: 'CHE', group: 'Home health' },
  { t: 'ADUS', group: 'Home health' },

  // HCIT
  { t: 'TDOC', group: 'HCIT' },
  { t: 'HNGE', group: 'HCIT' },
  { t: 'AMWL', group: 'HCIT' },
  { t: 'OMDA', group: 'HCIT' },
  { t: 'OPRX', group: 'HCIT' },
  { t: 'HCAT', group: 'HCIT' },
  { t: 'HQY', group: 'HCIT' },
  { t: 'OMCL', group: 'HCIT' },
  { t: 'VEEV', group: 'HCIT' },
  { t: 'WAY', group: 'HCIT' },
  { t: 'PHR', group: 'HCIT' },
  { t: 'DOCS', group: 'HCIT' },
  { t: 'HIMS', group: 'HCIT' },
  { t: 'CCSI', group: 'HCIT' },
  { t: 'CTEV', group: 'HCIT' },
  { t: 'DH', group: 'HCIT' },
  { t: 'GDRX', group: 'HCIT' },
  { t: 'PME', group: 'HCIT', sec: null, name: 'Pro Medicus Limited', note: 'Listed on the ASX, no SEC filings. Picked up in step 2 from ASX announcements' },
  { t: 'SECTB', group: 'HCIT', sec: null, name: 'Sectra AB', note: 'Listed on Nasdaq Stockholm, no SEC filings. Picked up in step 2 from its press release feed' },

  // CROs/pharma services
  { t: 'CERT', group: 'CROs/pharma services' },
  { t: 'FTRE', group: 'CROs/pharma services' },

  // Healthcare REITs
  { t: 'WELL', group: 'Healthcare REITs' },
  { t: 'VTR', group: 'Healthcare REITs' },
  { t: 'AHR', group: 'Healthcare REITs' },
  { t: 'SNDA', group: 'Healthcare REITs' },
  { t: 'BKD', group: 'Healthcare REITs' },
  { t: 'JAN', group: 'Healthcare REITs' },
  { t: 'MPT', group: 'Healthcare REITs' },
  { t: 'NHI', group: 'Healthcare REITs' },
  { t: 'CTRE', group: 'Healthcare REITs' },
  { t: 'DOC', group: 'Healthcare REITs' },
  { t: 'HR', group: 'Healthcare REITs' },
  { t: 'ARE', group: 'Healthcare REITs' },

  // Animal health
  { t: 'ELAN', group: 'Animal health' },
  { t: 'ZTS', group: 'Animal health' },
  { t: 'IDXX', group: 'Animal health' },
];

/*
 * If the SEC's ticker list ever fails to match one of the names above, the run
 * report lists it as unresolved. Fix it by adding the ticker and its 10-digit
 * SEC ID (CIK) here, for example:  XYZ: '0001234567'
 */
const CIK_OVERRIDES = {};

module.exports = { COVERAGE, CIK_OVERRIDES };
