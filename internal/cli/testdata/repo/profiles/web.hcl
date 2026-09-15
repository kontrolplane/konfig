package "nginx" {
  ensure = "present"
}

file "nginx_conf" {
  path    = "/etc/nginx/nginx.conf"
  ensure  = "file"
  mode    = "0644"
  owner   = "root"
  content = "worker_processes ${value.worker_processes};\n"
}

service "nginx" {
  ensure  = "running"
  enabled = true
  require = [package.nginx]
  watch   = [file.nginx_conf]
}
