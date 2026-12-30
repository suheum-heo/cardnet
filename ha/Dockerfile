FROM postgres:16-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip python3-psycopg2 curl && pip3 install --break-system-packages --no-cache-dir 'patroni[etcd3]==4.0.6' && rm -rf /var/lib/apt/lists/*
COPY wal.py guard.py start.sh /opt/cardnet/
RUN mkdir -p /archive /fence && touch /fence/pg1 /fence/pg2 /fence/pg3 && chown -R postgres:postgres /fence /archive
USER postgres
ENTRYPOINT ["sh","/opt/cardnet/start.sh"]
