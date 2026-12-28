package model

// Network views are read-only projections used to build network snapshots.
// They are intentionally separate from GORM models so the snapshot query never
// loads node secrets, remarks or unrelated credentials.
type NetworkForward struct {
	ID            int64
	UserID        int64
	UserName      string
	Name          string
	TunnelID      int64
	TunnelName    string
	RemoteAddr    string
	Strategy      string
	Status        int
	PauseReason   string
	PausePending  int
	ResumePending int
	Inx           int
}

type NetworkNode struct {
	ID              int64
	Name            string
	Status          int
	ServerIP        string
	ServerIPv4      string
	ServerIPv6      string
	ExtraIPs        string
	TCPListenAddr   string
	UDPListenAddr   string
	CountryOverride string
	CountryCode     string
	CountrySource   string
	CountryName     string
}

type NetworkTunnel struct {
	ID           int64
	Name         string
	Status       int
	IPPreference string
}

type NetworkChainEntry struct {
	TunnelID int64
	NodeID   int64
	Protocol string
}
