value "web" {
  priority = 10

  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }

  data = {
    motd_owner       = "platform"
    worker_processes = "4"
  }
}

module "motd" {
  document = "modules/motd.hcl"

  parameter "owner" {
    default = "unknown"
  }
}

profile "web" {
  priority = 20
  document = "profiles/web.hcl"

  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }

  include "motd" {
    args = {
      owner = "platform"
    }
  }
}
