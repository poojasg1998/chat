import { Component, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService, User } from '../../services/auth.service';

@Component({
  selector: 'app-signup',
  templateUrl: './signup.page.html',
  styleUrls: ['./signup.page.scss'],
  standalone: false,
})
export class SignupPage implements OnInit {
  name = '';
  email = '';
  password = '';
  error = '';

  constructor(
    private authService: AuthService,
    private router: Router
  ) {}

  ngOnInit() {
    if (this.authService.currentUserValue) {
      this.router.navigate(['/dashboard']);
    }
  }

  signup() {
    if (!this.name || !this.email || !this.password) {
      this.error = 'Please fill out all fields';
      return;
    }

    this.error = '';
    const newUser: User = {
      name: this.name,
      email: this.email,
      password: this.password
    };

    this.authService.signup(newUser).subscribe({
      next: () => {
        // Redirect to login page so they can log in manually
        this.router.navigate(['/login']);
      },
      error: () => {
        this.error = 'Error connecting to server. Is json-server running?';
      }
    });
  }
}
