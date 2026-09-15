file "motd" {
  path    = "/etc/motd"
  ensure  = "file"
  mode    = "0644"
  content = "managed by ${params.owner}\n"
}
