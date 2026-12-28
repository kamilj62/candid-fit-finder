export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      agent_runs: {
        Row: {
          completed_at: string | null
          created_at: string
          id: string
          operation: string
          status: string
          user_id: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          id?: string
          operation: string
          status?: string
          user_id: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          id?: string
          operation?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      agent_run_results: {
        Row: {
          created_at: string
          events: Json
          request: Json
          resume_id: string
          run_id: string
          status: string
          usage: Json
          user_id: string
        }
        Insert: {
          created_at?: string
          events: Json
          request: Json
          resume_id: string
          run_id: string
          status: string
          usage: Json
          user_id: string
        }
        Update: {
          created_at?: string
          events?: Json
          request?: Json
          resume_id?: string
          run_id?: string
          status?: string
          usage?: Json
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_run_results_user_id_resume_id_fkey"
            columns: ["user_id", "resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "agent_run_results_user_id_run_id_fkey"
            columns: ["user_id", "run_id"]
            isOneToOne: true
            referencedRelation: "agent_runs"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      agent_run_jobs: {
        Row: {
          application_url_snapshot: string | null
          assessment: string | null
          created_at: string
          company_snapshot: string | null
          draft_cover_letter: string | null
          draft_resume: string | null
          fit_score: number
          original_fit_score: number
          eligibility_penalty: number
          eligibility_penalties: Json
          eligibility_assessment: Json
          gaps: string[]
          job_id: string
          rank: number
          reasons: string[]
          recommendation: string
          recommended_resume_id: string | null
          run_id: string
          resume_id: string | null
          resume_selection_mode: string
          resume_scores: Json
          uncertainties: string[]
          user_id: string
          verdict: string | null
          provider_listing_redacted_at: string | null
          job_title_snapshot: string | null
          source_attribution_snapshot: string | null
        }
        Insert: {
          application_url_snapshot?: string | null
          assessment?: string | null
          created_at?: string
          company_snapshot?: string | null
          draft_cover_letter?: string | null
          draft_resume?: string | null
          fit_score: number
          original_fit_score: number
          eligibility_penalty: number
          eligibility_penalties: Json
          eligibility_assessment: Json
          gaps?: string[]
          job_id: string
          rank: number
          reasons?: string[]
          recommendation: string
          recommended_resume_id?: string | null
          run_id: string
          resume_id?: string | null
          resume_selection_mode?: string
          resume_scores?: Json
          uncertainties?: string[]
          user_id: string
          verdict?: string | null
          provider_listing_redacted_at?: string | null
          job_title_snapshot?: string | null
          source_attribution_snapshot?: string | null
        }
        Update: {
          application_url_snapshot?: string | null
          assessment?: string | null
          created_at?: string
          company_snapshot?: string | null
          draft_cover_letter?: string | null
          draft_resume?: string | null
          fit_score?: number
          original_fit_score?: number
          eligibility_penalty?: number
          eligibility_penalties?: Json
          eligibility_assessment?: Json
          gaps?: string[]
          job_id?: string
          rank?: number
          reasons?: string[]
          recommendation?: string
          recommended_resume_id?: string | null
          run_id?: string
          resume_id?: string | null
          resume_selection_mode?: string
          resume_scores?: Json
          uncertainties?: string[]
          user_id?: string
          verdict?: string | null
          provider_listing_redacted_at?: string | null
          job_title_snapshot?: string | null
          source_attribution_snapshot?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_run_jobs_user_id_job_id_fkey"
            columns: ["user_id", "job_id"]
            isOneToOne: false
            referencedRelation: "job_matches"
            referencedColumns: ["user_id", "job_id"]
          },
          {
            foreignKeyName: "agent_run_jobs_user_id_run_id_fkey"
            columns: ["user_id", "run_id"]
            isOneToOne: false
            referencedRelation: "agent_run_results"
            referencedColumns: ["user_id", "run_id"]
          },
          {
            foreignKeyName: "agent_run_jobs_resume_owner_fkey"
            columns: ["user_id", "resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "agent_run_jobs_recommended_resume_owner_fkey"
            columns: ["user_id", "recommended_resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      application_events: {
        Row: {
          application_id: string
          created_at: string
          details: Json
          from_status: Database["public"]["Enums"]["application_status"] | null
          id: string
          kind: string
          revision: number
          to_status: Database["public"]["Enums"]["application_status"]
          user_id: string
        }
        Insert: {
          application_id: string
          created_at?: string
          details?: Json
          from_status?: Database["public"]["Enums"]["application_status"] | null
          id?: string
          kind: string
          revision: number
          to_status: Database["public"]["Enums"]["application_status"]
          user_id: string
        }
        Update: {
          application_id?: string
          created_at?: string
          details?: Json
          from_status?: Database["public"]["Enums"]["application_status"] | null
          id?: string
          kind?: string
          revision?: number
          to_status?: Database["public"]["Enums"]["application_status"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "application_events_user_id_application_id_fkey"
            columns: ["user_id", "application_id"]
            isOneToOne: false
            referencedRelation: "applications"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      applications: {
        Row: {
          application_url_snapshot: string | null
          approved_at: string | null
          approved_draft_version: number | null
          approved_resume_id: string | null
          created_at: string
          company_snapshot: string | null
          draft_cover_letter: string
          draft_resume: string
          draft_version: number
          id: string
          job_title_snapshot: string | null
          job_id: string
          resume_id: string
          revision: number
          status: Database["public"]["Enums"]["application_status"]
          source_attribution_snapshot: string | null
          submitted_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          application_url_snapshot?: string | null
          approved_at?: string | null
          approved_draft_version?: number | null
          approved_resume_id?: string | null
          created_at?: string
          company_snapshot?: string | null
          draft_cover_letter?: string
          draft_resume?: string
          draft_version?: number
          id?: string
          job_id: string
          job_title_snapshot?: string | null
          resume_id: string
          revision?: number
          status?: Database["public"]["Enums"]["application_status"]
          source_attribution_snapshot?: string | null
          submitted_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          application_url_snapshot?: string | null
          approved_at?: string | null
          approved_draft_version?: number | null
          approved_resume_id?: string | null
          created_at?: string
          company_snapshot?: string | null
          draft_cover_letter?: string
          draft_resume?: string
          draft_version?: number
          id?: string
          job_id?: string
          job_title_snapshot?: string | null
          resume_id?: string
          revision?: number
          status?: Database["public"]["Enums"]["application_status"]
          source_attribution_snapshot?: string | null
          submitted_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "applications_user_id_approved_resume_id_fkey"
            columns: ["user_id", "approved_resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "applications_user_id_job_id_fkey"
            columns: ["user_id", "job_id"]
            isOneToOne: true
            referencedRelation: "job_matches"
            referencedColumns: ["user_id", "job_id"]
          },
          {
            foreignKeyName: "applications_user_id_resume_id_fkey"
            columns: ["user_id", "resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      candidate_profiles: {
        Row: {
          certifications: Json
          contact_email: string
          created_at: string
          education: Json
          eligibility: Json
          employment: Json
          experience_level: Database["public"]["Enums"]["experience_level"] | null
          full_name: string
          github_url: string
          linkedin_url: string
          max_commute_minutes: number | null
          maximum_salary: number | null
          minimum_salary: number | null
          phone: string
          portfolio_url: string
          projects: Json
          preferred_location: string
          preferred_titles: string[]
          salary_currency: string
          search_mode: Database["public"]["Enums"]["search_mode"]
          technical_skills: string[]
          updated_at: string
          user_id: string
          work_authorization: string
        }
        Insert: {
          certifications?: Json
          contact_email?: string
          created_at?: string
          education?: Json
          eligibility?: Json
          employment?: Json
          experience_level?: Database["public"]["Enums"]["experience_level"] | null
          full_name?: string
          github_url?: string
          linkedin_url?: string
          max_commute_minutes?: number | null
          maximum_salary?: number | null
          minimum_salary?: number | null
          phone?: string
          portfolio_url?: string
          projects?: Json
          preferred_location?: string
          preferred_titles?: string[]
          salary_currency?: string
          search_mode?: Database["public"]["Enums"]["search_mode"]
          technical_skills?: string[]
          updated_at?: string
          user_id: string
          work_authorization?: string
        }
        Update: {
          certifications?: Json
          contact_email?: string
          created_at?: string
          education?: Json
          eligibility?: Json
          employment?: Json
          experience_level?: Database["public"]["Enums"]["experience_level"] | null
          full_name?: string
          github_url?: string
          linkedin_url?: string
          max_commute_minutes?: number | null
          maximum_salary?: number | null
          minimum_salary?: number | null
          phone?: string
          portfolio_url?: string
          projects?: Json
          preferred_location?: string
          preferred_titles?: string[]
          salary_currency?: string
          search_mode?: Database["public"]["Enums"]["search_mode"]
          technical_skills?: string[]
          updated_at?: string
          user_id?: string
          work_authorization?: string
        }
        Relationships: []
      }
      job_provider_controls: {
        Row: {
          cooldown_until: string | null
          enabled: boolean
          failed_refresh_backoff_seconds: number
          minimum_refresh_interval_seconds: number
          permission_status: string
          provider: string
          requests_per_day: number
          requests_per_month: number
          requests_per_minute: number
          updated_at: string
        }
        Insert: {
          cooldown_until?: string | null
          enabled?: boolean
          failed_refresh_backoff_seconds?: number
          minimum_refresh_interval_seconds?: number
          permission_status: string
          provider: string
          requests_per_day: number
          requests_per_month?: number
          requests_per_minute: number
          updated_at?: string
        }
        Update: {
          cooldown_until?: string | null
          enabled?: boolean
          failed_refresh_backoff_seconds?: number
          minimum_refresh_interval_seconds?: number
          permission_status?: string
          provider?: string
          requests_per_day?: number
          requests_per_month?: number
          requests_per_minute?: number
          updated_at?: string
        }
        Relationships: []
      }
      job_provider_feed_cache: {
        Row: {
          provider: string
          records: Json
          refreshed_at: string | null
          refresh_lease_until: string | null
          refresh_lease_id: string | null
          next_refresh_at: string | null
          updated_at: string
        }
        Insert: {
          provider: string
          records?: Json
          refreshed_at?: string | null
          refresh_lease_until?: string | null
          refresh_lease_id?: string | null
          next_refresh_at?: string | null
          updated_at?: string
        }
        Update: {
          provider?: string
          records?: Json
          refreshed_at?: string | null
          refresh_lease_until?: string | null
          refresh_lease_id?: string | null
          next_refresh_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_provider_feed_cache_provider_fkey"
            columns: ["provider"]
            isOneToOne: true
            referencedRelation: "job_provider_controls"
            referencedColumns: ["provider"]
          },
        ]
      }
      job_provider_query_cache: {
        Row: {
          cache_key: string
          provider: string
          records: Json
          refreshed_at: string | null
          refresh_lease_until: string | null
          refresh_lease_id: string | null
          retry_after_at: string | null
          updated_at: string
        }
        Insert: {
          cache_key: string
          provider: string
          records?: Json
          refreshed_at?: string | null
          refresh_lease_until?: string | null
          refresh_lease_id?: string | null
          retry_after_at?: string | null
          updated_at?: string
        }
        Update: {
          cache_key?: string
          provider?: string
          records?: Json
          refreshed_at?: string | null
          refresh_lease_until?: string | null
          refresh_lease_id?: string | null
          retry_after_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_provider_query_cache_provider_fkey"
            columns: ["provider"]
            isOneToOne: false
            referencedRelation: "job_provider_controls"
            referencedColumns: ["provider"]
          },
        ]
      }
      himalayas_listing_tombstones: {
        Row: { external_id_hash: string; redacted_at: string }
        Insert: { external_id_hash: string; redacted_at?: string }
        Update: { external_id_hash?: string; redacted_at?: string }
        Relationships: []
      }
      job_provider_request_budget: {
        Row: {
          day_count: number
          day_window: string
          month_count: number
          month_window: string
          minute_count: number
          minute_window: string
          provider: string
          updated_at: string
        }
        Insert: {
          day_count?: number
          day_window: string
          month_count?: number
          month_window?: string
          minute_count?: number
          minute_window: string
          provider: string
          updated_at?: string
        }
        Update: {
          day_count?: number
          day_window?: string
          month_count?: number
          month_window?: string
          minute_count?: number
          minute_window?: string
          provider?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_provider_request_budget_provider_fkey"
            columns: ["provider"]
            isOneToOne: true
            referencedRelation: "job_provider_controls"
            referencedColumns: ["provider"]
          },
        ]
      }
      job_matches: {
        Row: {
          created_at: string
          fit_score: number
          original_fit_score: number
          eligibility_penalty: number
          eligibility_penalties: Json
          eligibility_assessment: Json
          gaps: string[]
          job_id: string
          preferred_skills: string[]
          reasons: string[]
          recommendation: string
          recommended_resume_id: string | null
          required_skills: string[]
          resume_override_id: string | null
          resume_id: string | null
          resume_selection_mode: string
          status: Database["public"]["Enums"]["job_match_status"]
          uncertainties: string[]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          fit_score: number
          original_fit_score: number
          eligibility_penalty: number
          eligibility_penalties: Json
          eligibility_assessment: Json
          gaps: string[]
          job_id: string
          preferred_skills?: string[]
          reasons: string[]
          recommendation: string
          recommended_resume_id?: string | null
          required_skills?: string[]
          resume_override_id?: string | null
          resume_id?: string | null
          resume_selection_mode?: string
          status?: Database["public"]["Enums"]["job_match_status"]
          uncertainties?: string[]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          fit_score?: number
          original_fit_score?: number
          eligibility_penalty?: number
          eligibility_penalties?: Json
          eligibility_assessment?: Json
          gaps?: string[]
          job_id?: string
          preferred_skills?: string[]
          reasons?: string[]
          recommendation?: string
          recommended_resume_id?: string | null
          required_skills?: string[]
          resume_override_id?: string | null
          resume_id?: string | null
          resume_selection_mode?: string
          status?: Database["public"]["Enums"]["job_match_status"]
          uncertainties?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_matches_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_matches_user_id_resume_id_fkey"
            columns: ["user_id", "resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "job_matches_recommended_resume_owner_fkey"
            columns: ["user_id", "recommended_resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "job_matches_resume_override_owner_fkey"
            columns: ["user_id", "resume_override_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      job_match_resume_scores: {
        Row: {
          created_at: string
          eligibility_assessment: Json
          eligibility_penalties: Json
          eligibility_penalty: number
          fit_score: number
          gaps: string[]
          job_id: string
          matching_qualifications: string[]
          original_fit_score: number
          recommendation: string
          resume_id: string
          uncertainties: string[]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          eligibility_assessment?: Json
          eligibility_penalties?: Json
          eligibility_penalty?: number
          fit_score: number
          gaps?: string[]
          job_id: string
          matching_qualifications?: string[]
          original_fit_score: number
          recommendation: string
          resume_id: string
          uncertainties?: string[]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          eligibility_assessment?: Json
          eligibility_penalties?: Json
          eligibility_penalty?: number
          fit_score?: number
          gaps?: string[]
          job_id?: string
          matching_qualifications?: string[]
          original_fit_score?: number
          recommendation?: string
          resume_id?: string
          uncertainties?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          { foreignKeyName: "job_match_resume_scores_user_id_job_id_fkey"; columns: ["user_id", "job_id"]; isOneToOne: false; referencedRelation: "job_matches"; referencedColumns: ["user_id", "job_id"] },
          { foreignKeyName: "job_match_resume_scores_user_id_resume_id_fkey"; columns: ["user_id", "resume_id"]; isOneToOne: false; referencedRelation: "resumes"; referencedColumns: ["user_id", "id"] },
        ]
      }
      jobs: {
        Row: {
          application_url: string | null
          category: string | null
          company: string
          created_at: string
          description_completeness: string
          source_attribution: string
          employment_type: string | null
          geographic_eligibility: string | null
          description: string
          external_id: string
          id: string
          location: string
          posted_at: string | null
          provider_availability_checked_at: string | null
          provider_closed_at: string | null
          provider_expires_at: string | null
          provider_redacted_at: string | null
          provider_metadata: Json
          salary_max: number | null
          salary_min: number | null
          salary_currency: string | null
          salary_period: string | null
          seniority: string | null
          source: string
          title: string
          updated_at: string
          url: string | null
          source_url: string | null
          workplace: string
        }
        Insert: {
          application_url?: string | null
          category?: string | null
          company: string
          created_at?: string
          description_completeness?: string
          source_attribution?: string
          employment_type?: string | null
          geographic_eligibility?: string | null
          description: string
          external_id: string
          id?: string
          location: string
          posted_at?: string | null
          provider_availability_checked_at?: string | null
          provider_closed_at?: string | null
          provider_expires_at?: string | null
          provider_redacted_at?: string | null
          provider_metadata?: Json
          salary_max?: number | null
          salary_min?: number | null
          salary_currency?: string | null
          salary_period?: string | null
          seniority?: string | null
          source: string
          title: string
          updated_at?: string
          url?: string | null
          source_url?: string | null
          workplace: string
        }
        Update: {
          application_url?: string | null
          category?: string | null
          company?: string
          created_at?: string
          description_completeness?: string
          source_attribution?: string
          employment_type?: string | null
          geographic_eligibility?: string | null
          description?: string
          external_id?: string
          id?: string
          location?: string
          posted_at?: string | null
          provider_availability_checked_at?: string | null
          provider_closed_at?: string | null
          provider_expires_at?: string | null
          provider_redacted_at?: string | null
          provider_metadata?: Json
          salary_max?: number | null
          salary_min?: number | null
          salary_currency?: string | null
          salary_period?: string | null
          seniority?: string | null
          source?: string
          title?: string
          updated_at?: string
          url?: string | null
          source_url?: string | null
          workplace?: string
        }
        Relationships: []
      }
      resumes: {
        Row: {
          archived_at: string | null
          category: string
          created_at: string
          deletion_pending_at: string | null
          id: string
          is_default: boolean
          label: string
          object_path: string | null
          original_filename: string | null
          resume_text: string
          series_id: string
          user_id: string
          version: number
        }
        Insert: {
          archived_at?: string | null
          category: string
          created_at?: string
          deletion_pending_at?: string | null
          id?: string
          is_default?: boolean
          label: string
          object_path?: string | null
          original_filename?: string | null
          resume_text?: string
          series_id?: string
          user_id: string
          version: number
        }
        Update: {
          archived_at?: string | null
          category?: string
          created_at?: string
          deletion_pending_at?: string | null
          id?: string
          is_default?: boolean
          label?: string
          object_path?: string | null
          original_filename?: string | null
          resume_text?: string
          series_id?: string
          user_id?: string
          version?: number
        }
        Relationships: []
      }
    }
    Views: { [_ in never]: never }
    Functions: {
      archive_resume_family: {
        Args: { p_resume_id: string }
        Returns: undefined
      }
      begin_resume_family_delete: {
        Args: { p_resume_id: string }
        Returns: Json
      }
      finalize_resume_family_delete: {
        Args: { p_resume_id: string }
        Returns: boolean
      }
      set_default_resume: {
        Args: { p_resume_id: string }
        Returns: undefined
      }
      update_resume_family_metadata: {
        Args: { p_category: string; p_label: string; p_resume_id: string }
        Returns: undefined
      }
      reserve_job_provider_request: {
        Args: { p_provider: string; p_user_id: string }
        Returns: Json
      }
      set_job_provider_cooldown: {
        Args: { p_provider: string; p_seconds: number; p_user_id: string }
        Returns: undefined
      }
      claim_job_provider_snapshot: {
        Args: { p_cache_key: string; p_provider: string; p_user_id: string }
        Returns: Json
      }
      complete_job_provider_snapshot: {
        Args: { p_cache_key: string; p_closed_external_ids?: string[]; p_lease_id: string; p_provider: string; p_records: Json; p_user_id: string }
        Returns: Json
      }
      release_job_provider_snapshot: {
        Args: { p_cache_key: string; p_closed_external_ids?: string[]; p_lease_id: string; p_provider: string; p_user_id: string }
        Returns: undefined
      }
      redact_himalayas_listing_content: {
        Args: { p_as_of?: string; p_closed_external_ids?: string[] }
        Returns: number
      }
      claim_jobicy_snapshot: {
        Args: { p_user_id: string }
        Returns: Json
      }
      complete_jobicy_snapshot: {
        Args: { p_lease_id: string; p_records: Json; p_user_id: string }
        Returns: undefined
      }
      release_jobicy_snapshot: {
        Args: { p_lease_id: string; p_user_id: string }
        Returns: undefined
      }
      create_application: {
        Args: {
          p_job_id: string
          p_resume_id: string
        }
        Returns: Database["public"]["Tables"]["applications"]["Row"]
      }
      create_resume_version: {
        Args: {
          p_category: string
          p_label: string
          p_object_path?: string
          p_original_filename?: string
          p_previous_id?: string
          p_resume_text: string
        }
        Returns: Database["public"]["Tables"]["resumes"]["Row"]
      }
      finish_agent_run: {
        Args: {
          p_run_id: string
          p_status: string
          p_user_id: string
        }
        Returns: undefined
      }
      persist_agent_result: {
        Args: {
          p_events: Json
          p_jobs: Json
          p_request: Json
          p_resume_id: string
          p_run_id: string
          p_status: string
          p_usage: Json
          p_user_id: string
        }
        Returns: Json
      }
      record_job_search: {
        Args: {
          p_matches: Json
          p_resume_id: string
          p_user_id: string
        }
        Returns: Json
      }
      record_job_search_with_resume_selection: {
        Args: { p_matches: Json; p_resume_id: string | null; p_selection_mode: string; p_user_id: string }
        Returns: Json
      }
      set_job_match_resume_selection: {
        Args: { p_job_id: string; p_resume_id: string | null }
        Returns: Json
      }
      reserve_agent_run: {
        Args: {
          p_operation: string
          p_per_day: number
          p_per_minute: number
          p_user_id: string
        }
        Returns: Json
      }
      save_application_draft: {
        Args: {
          p_draft_cover_letter: string
          p_draft_resume: string
          p_id: string
          p_resume_id: string
          p_revision: number
        }
        Returns: Database["public"]["Tables"]["applications"]["Row"]
      }
      transition_application: {
        Args: {
          p_confirm_submission?: boolean
          p_id: string
          p_revision: number
          p_status: Database["public"]["Enums"]["application_status"]
        }
        Returns: Database["public"]["Tables"]["applications"]["Row"]
      }
    }
    Enums: {
      application_status: "discovered" | "shortlisted" | "preparing" | "ready_for_review" | "approved" | "submitted" | "interview" | "rejected" | "offer" | "withdrawn"
      experience_level: "entry" | "mid" | "senior"
      job_match_status: "discovered" | "saved" | "dismissed"
      search_mode: "remote" | "nearby" | "both"
    }
    CompositeTypes: { [_ in never]: never }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      application_status: ["discovered", "shortlisted", "preparing", "ready_for_review", "approved", "submitted", "interview", "rejected", "offer", "withdrawn"],
      experience_level: ["entry", "mid", "senior"],
      job_match_status: ["discovered", "saved", "dismissed"],
      search_mode: ["remote", "nearby", "both"],
    },
  },
} as const
