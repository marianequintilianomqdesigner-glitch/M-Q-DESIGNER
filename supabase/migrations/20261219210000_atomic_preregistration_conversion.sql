-- Conversao atomica de pre-cadastro: conserva snapshots financeiros, arquiva
-- dados operacionais, registra auditoria, remove tokens/pre-cadastro e notifica.
CREATE OR REPLACE FUNCTION public.claim_pre_registered_account(p_token_hash text,p_new_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_token public.pre_registration_tokens%rowtype; v_pre public.pre_registered_clients%rowtype;
 v_appointments integer:=0; v_payments integer:=0; v_receipts integer:=0;
 v_requests integer:=0; v_pendencies integer:=0; v_archives integer:=0; v_existing jsonb;
BEGIN
 IF p_token_hash IS NULL OR btrim(p_token_hash)='' OR p_new_user_id IS NULL THEN RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode='P0001'; END IF;
 IF auth.uid() IS NOT NULL AND auth.uid()<>p_new_user_id AND NOT public.is_admin_or_owner() AND coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso negado.' USING errcode='42501'; END IF;
 SELECT * INTO v_token FROM public.pre_registration_tokens WHERE token_hash=p_token_hash FOR UPDATE;
 IF NOT FOUND THEN
   SELECT details INTO v_existing FROM public.audit_logs WHERE action='preregistration_converted_and_deleted' AND details->>'token_hash'=p_token_hash AND details->>'profile_id'=p_new_user_id::text ORDER BY created_at DESC LIMIT 1;
   IF v_existing IS NOT NULL THEN RETURN jsonb_build_object('success',true,'ok',true,'code','converted','already_converted',true,'pre_client_id',v_existing->>'pre_client_id','profile_id',p_new_user_id,'pre_client_deleted',true); END IF;
   RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode='P0001';
 END IF;
 IF v_token.status<>'active' OR v_token.used_at IS NOT NULL OR v_token.expires_at<now() OR v_token.pre_registered_client_id IS NULL THEN RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_new_user_id) THEN RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING errcode='P0001'; END IF;
 SELECT * INTO v_pre FROM public.pre_registered_clients WHERE id=v_token.pre_registered_client_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode='P0001'; END IF;
 UPDATE public.appointments SET client_id=p_new_user_id,pre_registered_client_id=NULL,updated_at=now() WHERE pre_registered_client_id=v_pre.id; GET DIAGNOSTICS v_appointments=ROW_COUNT;
 UPDATE public.payments SET client_id=p_new_user_id,pre_client_id=NULL WHERE pre_client_id=v_pre.id; GET DIAGNOSTICS v_payments=ROW_COUNT;
 UPDATE public.payment_receipts SET client_id=p_new_user_id,pre_client_id=NULL WHERE pre_client_id=v_pre.id; GET DIAGNOSTICS v_receipts=ROW_COUNT;
 UPDATE public.appointment_renewal_requests SET client_id=p_new_user_id,pre_client_id=NULL WHERE pre_client_id=v_pre.id; GET DIAGNOSTICS v_requests=ROW_COUNT;
 UPDATE public.admin_pendencies SET client_id=p_new_user_id,pre_client_id=NULL,updated_at=now() WHERE pre_client_id=v_pre.id; GET DIAGNOSTICS v_pendencies=ROW_COUNT;
 UPDATE public.system_archives SET owner_user_id=p_new_user_id WHERE is_anonymized=false AND (payload->>'pre_registered_client_id'=v_pre.id::text OR payload->>'pre_client_id'=v_pre.id::text); GET DIAGNOSTICS v_archives=ROW_COUNT;
 INSERT INTO public.system_archives(archive_category,source_table,source_record_id,owner_user_id,client_display_label,is_anonymized,title,subtitle,original_status,archive_reason,reference_date,payload,archived_by)
 VALUES('converted_pre_registered_client','pre_registered_clients',v_pre.id,p_new_user_id,v_pre.first_name,false,'Pre-cadastro convertido','Conversao via link unico',v_pre.status,'Cadastro concluido via link unico',now(),jsonb_build_object('pre_client_id',v_pre.id,'first_name',v_pre.first_name,'phone',v_pre.phone,'contact_channel',v_pre.contact_channel,'created_at',v_pre.created_at,'converted_profile_id',p_new_user_id,'migrated_appointments',v_appointments,'migrated_payments',v_payments,'migrated_receipts',v_receipts,'migrated_renewal_requests',v_requests,'migrated_pendencies',v_pendencies,'conversion_snapshot',true),p_new_user_id)
 ON CONFLICT(source_table,source_record_id,archive_category) DO NOTHING;
 INSERT INTO public.audit_logs(user_id,action,resource,details) VALUES(p_new_user_id,'preregistration_converted_and_deleted','pre_registered_clients',jsonb_build_object('pre_client_id',v_pre.id,'profile_id',p_new_user_id,'token_hash',p_token_hash,'contact_channel',v_pre.contact_channel,'pre_client_name',v_pre.first_name,'migrated_appointments',v_appointments,'migrated_payments',v_payments,'migrated_receipts',v_receipts,'migrated_renewal_requests',v_requests,'migrated_pendencies',v_pendencies,'migrated_archives',v_archives,'pre_client_deleted',true));
 DELETE FROM public.pre_registration_tokens WHERE pre_registered_client_id=v_pre.id;
 DELETE FROM public.pre_registered_clients WHERE id=v_pre.id;
 UPDATE public.profiles SET whatsapp_verified=false,whatsapp_verified_at=NULL,whatsapp_verified_phone=NULL,first_login_completed_at=NULL WHERE id=p_new_user_id AND role='client';
 INSERT INTO public.notification_events(recipient_role,event_type,title,message,metadata,category,related_entity_type,related_entity_id)
 VALUES('admin','pre_registration_converted_and_deleted','Cadastro concluido via link unico',format('%s concluiu o cadastro usando o link unico de pre-cadastro e o pre-cadastro foi excluido automaticamente.',v_pre.first_name),jsonb_build_object('pre_client_id',v_pre.id,'profile_id',p_new_user_id,'pre_client_name',v_pre.first_name,'contact_channel',v_pre.contact_channel,'migrated_appointments',v_appointments,'pre_client_deleted',true,'origin','preregistration_link'),'general','profile',p_new_user_id);
 RETURN jsonb_build_object('success',true,'ok',true,'code','converted','profile_id',p_new_user_id,'pre_client_id',v_pre.id,'contact_channel',v_pre.contact_channel,'migrated_appointments',v_appointments,'migrated_payments',v_payments,'migrated_receipts',v_receipts,'migrated_renewal_requests',v_requests,'migrated_pendencies',v_pendencies,'migrated_archives',v_archives,'pre_client_deleted',true,'token_status','deleted','notification_created',true);
END; $$;
REVOKE ALL ON FUNCTION public.claim_pre_registered_account(text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.claim_pre_registered_account(text,uuid) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
