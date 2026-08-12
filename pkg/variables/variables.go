package variables

// ServerServiceConfiguration holds the authentication-related environment
// variables. The names mirror kontrolplane so both backends configure alike.
type ServerServiceConfiguration struct {
	JwtSigningToken    string `env:"JWT_SIGNING_TOKEN"`
	JwtTokenExpiry     int    `env:"JWT_TOKEN_EXPIRY" envDefault:"72"`
	GithubClientId     string `env:"GITHUB_CLIENT_ID"`
	GithubClientSecret string `env:"GITHUB_CLIENT_SECRET"`
	GithubCallbackURL  string `env:"GITHUB_CALLBACK_URL" envDefault:"http://localhost:10720/authentication/github/callback"`
	FrontendURL        string `env:"FRONTEND_URL" envDefault:"http://localhost:5173"`
	// GitHub App used to clone private config repos. The controlplane signs a JWT
	// with the app private key, exchanges it for a short-lived installation token,
	// and clones with that. The private key is the PEM contents. The install URL
	// is derived from the app itself, so no slug is configured. Unset disables
	// private-repo sync.
	GithubAppId         string `env:"GITHUB_APP_ID"`
	GithubAppPrivateKey string `env:"GITHUB_APP_PRIVATE_KEY"`
	// Optional declarative git source: when GIT_SOURCE_URL is set, the
	// controlplane points every org that has no git source yet at this repo on
	// startup, so a deployment can be pointed at its config repo through the
	// environment instead of a manual `git-source set`.
	GitSourceURL    string `env:"GIT_SOURCE_URL"`
	GitSourceBranch string `env:"GIT_SOURCE_BRANCH" envDefault:"main"`
	// GitSourceInstallationId records the GitHub App installation on the
	// bootstrapped git source, so a private repo clones with an installation
	// token without the operator connecting the app in the UI first. 0 leaves it
	// to be set through the UI connect flow.
	GitSourceInstallationId int64 `env:"GIT_SOURCE_INSTALLATION_ID"`
	// Optional agent enrolment token: when AGENT_ENROLMENT_TOKEN is set, one
	// organisation owns it, so agents configured with the same value out of the
	// same .env enrol into that organisation with no console step. Exactly one
	// org may hold a token, so it is claimed once — by the organisation created
	// on first login, or by an existing token-less one at startup — and left
	// alone afterwards. Unset leaves every org with its own generated token.
	AgentEnrolmentToken string `env:"AGENT_ENROLMENT_TOKEN"`
	// Optional username/password login, enabled only when both are set. Lets the
	// CLI and API authenticate without GitHub OAuth (local stacks, testing).
	BasicAuthUser     string `env:"BASIC_AUTH_USER"`
	BasicAuthPassword string `env:"BASIC_AUTH_PASSWORD"`
}
