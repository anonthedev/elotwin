-- Featured-player LoRA adapters and the shared LoRA-aware Maia-3 23m ONNX.
-- Run once in the Supabase SQL Editor after 002_lock_down_access.sql.

insert into storage.buckets (id, name, public)
values ('lora-adapters', 'lora-adapters', false)
on conflict (id) do update set public = false;

insert into storage.buckets (id, name, public)
values ('maia-models', 'maia-models', true)
on conflict (id) do update set public = true;
