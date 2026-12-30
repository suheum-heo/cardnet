select json_build_object(
 'ts',clock_timestamp(),'wal_bytes',wal_bytes,'wal_fpi',wal_fpi,'wal_records',wal_records,
 'wal_writes',wal_write,'wal_syncs',wal_sync,'wal_write_ms',wal_write_time,
 'wal_sync_ms',wal_sync_time,'wal_buffers_full',wal_buffers_full,
 'checkpoints',checkpoints_timed+checkpoints_req,
 'checkpoint_write_ms',checkpoint_write_time,'checkpoint_sync_ms',checkpoint_sync_time,
 'checkpoint_buffers',buffers_checkpoint,'backend_buffers',buffers_backend,
 'backend_fsyncs',buffers_backend_fsync,'io',(select json_object_agg(backend_type,j) from
 (select backend_type,json_build_object('writes',sum(writes),'write_ms',sum(write_time),'read_ms',sum(read_time),'fsync_ms',sum(fsync_time)) j
 from pg_stat_io where backend_type in ('checkpointer','client backend','background writer') group by 1) t),
 'archived',archived_count,'archive_errors',failed_count,
 'hot_updates',(select sum(n_tup_hot_upd) from pg_stat_user_tables),
 'updates',(select sum(n_tup_upd) from pg_stat_user_tables))
from pg_stat_wal,pg_stat_bgwriter,pg_stat_archiver;
