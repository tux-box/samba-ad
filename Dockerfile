FROM debian:12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    PYTHONUNBUFFERED=1 \
    SAMBA_AD_PROJECT=/opt/samba-ad

# The whole project (scripts, web console, supervisord.conf, requirements.txt)
# goes to /opt/samba-ad. The same scripts drive a direct install.
COPY . /opt/samba-ad

# Install Samba AD DC, helper tools and the Python environment with the shared
# dependency script (also used by scripts/install.sh on a host).
RUN chmod 0755 /opt/samba-ad/scripts/*.sh /opt/samba-ad/scripts/*.py \
    && /opt/samba-ad/scripts/install-deps.sh

WORKDIR /opt/samba-ad

EXPOSE 53/tcp 53/udp 88/tcp 88/udp 135/tcp 137/udp 138/udp 139/tcp \
        389/tcp 445/tcp 464/tcp 464/udp 636/tcp 3268/tcp 3269/tcp 8080/tcp

ENTRYPOINT ["/opt/samba-ad/scripts/docker-entrypoint.sh"]
