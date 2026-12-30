// Command broker-status checks the actual payments partition without
// launching a JVM for every health probe during a broker outage.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/segmentio/kafka-go"
)

func main() {
	if len(os.Args) != 2 {
		log.Fatal("expected one bootstrap broker")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	c := kafka.Client{Addr: kafka.TCP(os.Args[1])}
	m, err := c.Metadata(ctx, &kafka.MetadataRequest{Topics: []string{"payments"}})
	if err != nil {
		log.Fatal(err)
	}
	if len(m.Topics) != 1 || len(m.Topics[0].Partitions) != 1 || m.Topics[0].Error != nil {
		log.Fatal("payments partition unavailable")
	}
	p := m.Topics[0].Partitions[0]
	if p.Error != nil || len(p.Replicas) != 3 || p.Leader.ID < 1 || p.Leader.ID > 3 {
		log.Fatal("no leader or wrong replication factor")
	}
	config, err := c.DescribeConfigs(ctx, &kafka.DescribeConfigsRequest{Resources: []kafka.DescribeConfigRequestResource{{ResourceType: kafka.ResourceTypeTopic, ResourceName: "payments", ConfigNames: []string{"min.insync.replicas"}}}})
	if err != nil {
		log.Fatal(err)
	}
	if len(config.Resources) != 1 || config.Resources[0].Error != nil {
		log.Fatal("configuration unavailable")
	}
	valid := false
	for _, entry := range config.Resources[0].ConfigEntries {
		if entry.ConfigName == "min.insync.replicas" && entry.ConfigValue == "2" {
			valid = true
		}
	}
	if !valid {
		log.Fatal("unexpected minimum ISR")
	}
	var isr []string
	for _, b := range p.Isr {
		isr = append(isr, fmt.Sprintf("k%d", b.ID))
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"leader": fmt.Sprintf("k%d", p.Leader.ID), "isr": isr}); err != nil {
		log.Fatal(err)
	}
}
