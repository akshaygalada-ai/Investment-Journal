import { createClient } from '@supabase/supabase-js';
const SUPABASE_URL = 'https://eslxhaqqqzicetwxrbsh.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVzbHhoYXFxcXppY2V0d3hyYnNoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4NjY5NzQsImV4cCI6MjA5NTQ0Mjk3NH0.osEX4RGyBhebgrR8Q-iI4HSjBL_gC2wvF-QJ1lUJ2FU';
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
