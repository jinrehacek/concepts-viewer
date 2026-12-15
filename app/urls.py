"""Every HTTP address the server answers. The WebSocket route is in asgi.py."""

from django.urls import re_path

import views
from storage import ID

urlpatterns = [
    re_path(r'^$', views.home),
    re_path(r'^archive/$', views.archive_page),
    re_path(r'^api/archive$', views.archive_list),
    re_path(r'^static/(?P<name>(?:viewer/)?[a-z-]+\.(?:js|css))$', views.static),
    re_path(r'^(?P<name>favicon\.svg|apple-touch-icon\.png|icon-192\.png|icon-512\.png|palette\.png)$', views.icon),
    re_path(r'^(?P<name>sw\.js|manifest\.webmanifest)$', views.pwa),
    re_path(r'^api/notes/blank$', views.blank),
    re_path(rf'^api/notes/(?P<ident>{ID})/pdf$', views.pdf),
    re_path(r'^healthz$', views.healthz),
    re_path(r'^api/notes$', views.notes),
    re_path(r'^api/library$', views.layout),
    re_path(rf'^api/notes/(?P<ident>{ID})$', views.note),
    re_path(rf'^api/notes/(?P<ident>{ID})/edits$', views.edits),
    re_path(rf'^(?P<kind>n|archive)/(?P<ident>{ID})(?P<rest>/.*)?$', views.note_file),
]

handler400 = views.bad_request
handler404 = views.not_found
handler500 = views.server_error
