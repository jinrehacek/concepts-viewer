"""Django settings, read from the environment. The other variables are read where they're used; README lists them all.

ALLOWED_HOSTS  comma-separated host names the server answers to (default: any)
SECRET_KEY     unused until accounts or sessions arrive; then it must be set and kept
"""

import os
import secrets

from django.utils.csp import CSP

DEBUG = False
# Nothing is signed yet: no sessions, cookies or tokens. A key that changes on every start is harmless until then.
SECRET_KEY = os.environ.get('SECRET_KEY') or secrets.token_urlsafe(50)
# Any host by default: the server sits behind Tailscale Serve or a reverse proxy, which picks the name.
ALLOWED_HOSTS = [h.strip() for h in os.environ.get('ALLOWED_HOSTS', '*').split(',') if h.strip()]

# Notes are folders on disk (storage.py), so there is no database yet. Accounts would add django.contrib.auth,
# django.contrib.sessions and a database here, and AuthMiddlewareStack around the WebSocket router in asgi.py.
DATABASES = {}
INSTALLED_APPS = []
MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'django.middleware.csp.ContentSecurityPolicyMiddleware',
    'views.noindex',
    'views.known_host',
]
# No CsrfViewMiddleware: writes need the X-Concepts-Action header instead, which a cross-site page can't send
# without a CORS preflight, and this server answers none. Revisit when session cookies arrive.
ROOT_URLCONF = 'urls'
APPEND_SLASH = False
USE_TZ = True

# Same as the old server. Radix injects <style> and style attributes, so inline styles stay allowed.
SECURE_CSP = {
    'default-src': [CSP.SELF],
    'script-src': [CSP.SELF, CSP.UNSAFE_INLINE],
    'style-src': [CSP.SELF, CSP.UNSAFE_INLINE],
    'img-src': [CSP.SELF, 'data:', 'blob:'],
    'base-uri': [CSP.NONE],
    'frame-ancestors': [CSP.NONE],
}
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = None
SECURE_CROSS_ORIGIN_OPENER_POLICY = None

# Request bodies are limited per route in asgi.py before Django reads them.
DATA_UPLOAD_MAX_MEMORY_SIZE = None

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'handlers': {'console': {'class': 'logging.StreamHandler'}},
    'loggers': {'django.request': {'handlers': ['console'], 'level': 'ERROR', 'propagate': False}},
}
